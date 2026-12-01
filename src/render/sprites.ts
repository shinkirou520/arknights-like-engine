import type { EnemyDef, OperatorDef, SkillDef } from '../data/schema';
import { CLASS_ICON, enemyIcon, iconUrl, images, isGameIcon, opIcon, RARITY_COLOR, skillIcon } from '../ui/icons';
import { CLASS_GLYPH } from './theme';

/**
 * Pre-rendered unit tokens. Drawing SVG images every frame is slow, so each (def, size) pair is
 * painted once into a canvas and reused until an image finishes loading (images.version changes).
 */
const cache = new Map<string, HTMLCanvasElement>();
let cacheVersion = -1;
/** Window resizes change every sprite size; drop the lot rather than grow without bound. */
const MAX_SPRITES = 800;

function cached(key: string, w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  if (cacheVersion !== images.version) {
    cache.clear();
    cacheVersion = images.version;
  }
  let c = cache.get(key);
  if (!c) {
    if (cache.size >= MAX_SPRITES) cache.clear();
    c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w));
    c.height = Math.max(1, Math.ceil(h));
    paint(c.getContext('2d')!);
    cache.set(key, c);
  }
  return c;
}

/** Image-independent sprites (glows) survive icon loads. */
const plain = new Map<string, HTMLCanvasElement>();
function cachedPlain(key: string, w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  let c = plain.get(key);
  if (!c) {
    if (plain.size >= MAX_SPRITES) plain.clear();
    c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w));
    c.height = Math.max(1, Math.ceil(h));
    paint(c.getContext('2d')!);
    plain.set(key, c);
  }
  return c;
}

/**
 * Soft radial glow of radius `r` (sprite is 2r × 2r): white core → `color` → transparent.
 * Replaces per-frame createRadialGradient for projectiles and gates.
 */
export function glowSprite(color: string, r: number, core = 0.35, coreColor = '#ffffff'): HTMLCanvasElement {
  const R = Math.max(2, Math.round(r));
  return cachedPlain(`glow|${color}|${R}|${core}|${coreColor}`, R * 2, R * 2, (ctx) => {
    const g = ctx.createRadialGradient(R, R, 0, R, R, R);
    if (core > 0) {
      g.addColorStop(0, coreColor);
      g.addColorStop(core, color);
    } else g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, R * 2, R * 2);
  });
}

/**
 * A sprite with a blurred halo baked in (instead of `shadowBlur` on every frame, which is one of
 * the slowest canvas operations). The result is padded by `blur` on each side.
 */
export function haloSprite(src: HTMLCanvasElement, color: string, blur: number): HTMLCanvasElement {
  const b = Math.max(1, Math.round(blur));
  const key = `halo|${spriteId(src)}|${color}|${b}`;
  return cached(key, src.width + b * 2, src.height + b * 2, (ctx) => {
    ctx.shadowColor = color;
    ctx.shadowBlur = b;
    ctx.drawImage(src, b, b);
  });
}

/** The sprite's silhouette filled with one colour (hit flashes, stun / slow tints). */
export function tintSprite(src: HTMLCanvasElement, color: string): HTMLCanvasElement {
  return cached(`tint|${spriteId(src)}|${color}`, src.width, src.height, (ctx) => {
    ctx.drawImage(src, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, src.width, src.height);
  });
}

const ids = new WeakMap<HTMLCanvasElement, number>();
let nextId = 1;
function spriteId(c: HTMLCanvasElement): number {
  let id = ids.get(c);
  if (!id) ids.set(c, (id = nextId++));
  return id;
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Draw an icon ref into a box: game-icons are tinted and contained, photos cover the box. */
function drawIcon(ctx: CanvasRenderingContext2D, ref: string, x: number, y: number, w: number, h: number, color = '#ffffff'): boolean {
  const img = images.get(iconUrl(ref, color));
  if (!img) return false;
  if (isGameIcon(ref)) {
    ctx.drawImage(img, x, y, w, h);
  } else {
    const s = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const iw = img.naturalWidth * s;
    const ih = img.naturalHeight * s;
    ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
  }
  return true;
}

function shade(hex: string, f: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const ch = (v: number) => Math.round(Math.max(0, Math.min(255, v * f)));
  return `rgb(${ch((n >> 16) & 255)},${ch((n >> 8) & 255)},${ch(n & 255)})`;
}

export function operatorSprite(def: OperatorDef, size: number): HTMLCanvasElement {
  const s = Math.round(size);
  return cached(`op|${def.id}|${def.icon}|${def.color}|${def.rarity}|${def.class}|${s}`, s, s, (ctx) => {
    const r = s * 0.14;
    const base = def.color ?? '#8a93a0';
    const g = ctx.createLinearGradient(0, 0, 0, s);
    g.addColorStop(0, shade(base, 0.55));
    g.addColorStop(1, '#101215');
    roundRect(ctx, 1, 1, s - 2, s - 2, r);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.save();
    ctx.clip();
    const ref = opIcon(def);
    const pad = isGameIcon(ref) ? s * 0.16 : 0;
    if (!drawIcon(ctx, ref, pad, pad, s - pad * 2, s - pad * 2)) {
      ctx.fillStyle = '#fff';
      ctx.font = `700 ${Math.round(s * 0.45)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(CLASS_GLYPH[def.class], s / 2, s / 2);
    }
    // Class badge.
    const b = s * 0.3;
    ctx.fillStyle = 'rgba(0,0,0,0.78)';
    ctx.fillRect(0, 0, b, b);
    drawIcon(ctx, CLASS_ICON[def.class], b * 0.14, b * 0.14, b * 0.72, b * 0.72, '#ffffff');
    // Bottom rarity stripe.
    ctx.fillStyle = RARITY_COLOR[def.rarity];
    ctx.fillRect(0, s - s * 0.06, s, s * 0.06);
    ctx.restore();
    roundRect(ctx, 1, 1, s - 2, s - 2, r);
    ctx.lineWidth = Math.max(1.5, s * 0.035);
    ctx.strokeStyle = RARITY_COLOR[def.rarity];
    ctx.stroke();
  });
}

const TIER_RING: Record<EnemyDef['level'], [string, number]> = {
  normal: ['#1a0c0d', 0.06],
  elite: ['#e6e9ee', 0.08],
  boss: ['#ffc23a', 0.11],
};

export function enemySprite(def: EnemyDef, size: number): HTMLCanvasElement {
  const s = Math.round(size);
  return cached(`en|${def.id}|${def.icon}|${def.color}|${s}`, s, s, (ctx) => {
    const c = s / 2;
    const [ring, rw] = TIER_RING[def.level];
    const base = def.color ?? '#c84040';
    const g = ctx.createRadialGradient(c, c * 0.7, s * 0.05, c, c, c);
    g.addColorStop(0, shade(base, 1.1));
    g.addColorStop(1, shade(base, 0.35));
    ctx.beginPath();
    ctx.arc(c, c, c - 1, 0, Math.PI * 2);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.save();
    ctx.clip();
    const ref = enemyIcon(def);
    const pad = isGameIcon(ref) ? s * 0.2 : 0;
    drawIcon(ctx, ref, pad, pad, s - pad * 2, s - pad * 2, '#fff4f0');
    ctx.restore();
    ctx.beginPath();
    ctx.arc(c, c, c - (s * rw) / 2 - 0.5, 0, Math.PI * 2);
    ctx.lineWidth = s * rw;
    ctx.strokeStyle = ring;
    ctx.stroke();
    if (def.level === 'boss') {
      // Crown of spikes for bosses.
      ctx.fillStyle = ring;
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        ctx.save();
        ctx.translate(c + Math.cos(a) * (c - 1), c + Math.sin(a) * (c - 1));
        ctx.rotate(a + Math.PI / 2);
        ctx.beginPath();
        ctx.moveTo(-s * 0.035, 0);
        ctx.lineTo(0, -s * 0.07);
        ctx.lineTo(s * 0.035, 0);
        ctx.fill();
        ctx.restore();
      }
    }
  });
}

/** Round skill badge (used for the "skill ready" bubble). */
export function skillSprite(skill: SkillDef, size: number): HTMLCanvasElement {
  const s = Math.round(size);
  return cached(`sk|${skill.name}|${skill.icon}|${s}`, s, s, (ctx) => {
    const c = s / 2;
    ctx.beginPath();
    ctx.arc(c, c, c - 1, 0, Math.PI * 2);
    ctx.fillStyle = '#1b1d21';
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, s * 0.08);
    ctx.strokeStyle = '#ffd23f';
    ctx.stroke();
    drawIcon(ctx, skillIcon(skill), s * 0.22, s * 0.22, s * 0.56, s * 0.56, '#ffd23f');
  });
}

/** Plain tinted icon sprite (status markers etc.). */
export function iconSprite(ref: string, size: number, color: string): HTMLCanvasElement | null {
  const s = Math.round(size);
  if (!images.get(iconUrl(ref, color))) return null;
  return cached(`ic|${ref}|${color}|${s}`, s, s, (ctx) => drawIcon(ctx, ref, 0, 0, s, s, color));
}
