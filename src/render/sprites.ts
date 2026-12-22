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

/** Operator standees are taller than wide. */
export const STANDEE_RATIO = 1.12;

/** Card outline with the top-right corner cut off. */
function standeePath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, cut: number): void {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w - cut, y);
  ctx.lineTo(x + w, y + cut);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.closePath();
}

/** Operator standee: `size` wide, `size × STANDEE_RATIO` tall. */
export function operatorSprite(def: OperatorDef, size: number): HTMLCanvasElement {
  const w = Math.round(size);
  const hgt = Math.round(size * STANDEE_RATIO);
  return cached(`op|${def.id}|${def.icon}|${def.color}|${def.rarity}|${def.class}|${w}`, w, hgt, (ctx) => {
    const base = def.color ?? '#8a93a0';
    const rare = RARITY_COLOR[def.rarity];
    const lw = Math.max(1.5, w * 0.04);
    const cut = w * 0.2;
    standeePath(ctx, 1, 1, w - 2, hgt - 2, cut);
    const g = ctx.createLinearGradient(0, 0, w * 0.35, hgt);
    g.addColorStop(0, shade(base, 0.95));
    g.addColorStop(0.55, shade(base, 0.42));
    g.addColorStop(1, '#0e1013');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.save();
    ctx.clip();
    // Light band behind the emblem.
    ctx.fillStyle = 'rgba(255,255,255,0.09)';
    ctx.beginPath();
    ctx.moveTo(w * 0.5, 0);
    ctx.lineTo(w * 0.86, 0);
    ctx.lineTo(w * 0.36, hgt);
    ctx.lineTo(0, hgt);
    ctx.fill();
    const ref = opIcon(def);
    if (isGameIcon(ref)) {
      const s = w * 0.74;
      const ix = (w - s) / 2;
      const iy = hgt * 0.53 - s / 2;
      ctx.globalAlpha = 0.55;
      drawIcon(ctx, ref, ix + w * 0.03, iy + w * 0.04, s, s, '#000000');
      ctx.globalAlpha = 1;
      if (!drawIcon(ctx, ref, ix, iy, s, s)) glyph(ctx, CLASS_GLYPH[def.class], w, hgt);
    } else if (!drawIcon(ctx, ref, 0, 0, w, hgt)) glyph(ctx, CLASS_GLYPH[def.class], w, hgt);
    // Class badge.
    const b = w * 0.3;
    ctx.fillStyle = 'rgba(8,9,11,0.86)';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(b, 0);
    ctx.lineTo(b, b * 0.72);
    ctx.lineTo(b * 0.72, b);
    ctx.lineTo(0, b);
    ctx.fill();
    drawIcon(ctx, CLASS_ICON[def.class], b * 0.17, b * 0.15, b * 0.66, b * 0.66, '#ffffff');
    // Foot: fade to dark with the rarity bar.
    const f = ctx.createLinearGradient(0, hgt * 0.72, 0, hgt);
    f.addColorStop(0, 'rgba(0,0,0,0)');
    f.addColorStop(1, 'rgba(0,0,0,0.6)');
    ctx.fillStyle = f;
    ctx.fillRect(0, hgt * 0.72, w, hgt * 0.28);
    ctx.fillStyle = rare;
    ctx.fillRect(0, hgt - lw * 1.7, w, lw * 1.7);
    ctx.restore();
    standeePath(ctx, lw / 2, lw / 2, w - lw, hgt - lw, cut);
    ctx.lineWidth = lw;
    ctx.strokeStyle = '#0a0b0d';
    ctx.stroke();
    standeePath(ctx, lw, lw, w - lw * 2, hgt - lw * 2, cut * 0.92);
    ctx.lineWidth = Math.max(1, lw * 0.6);
    ctx.strokeStyle = rare;
    ctx.stroke();
  });
}

function glyph(ctx: CanvasRenderingContext2D, text: string, w: number, hgt: number): void {
  ctx.fillStyle = '#fff';
  ctx.font = `700 ${Math.round(w * 0.45)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, hgt / 2);
}

const TIER_RING: Record<EnemyDef['level'], [string, number]> = {
  normal: ['#170b0c', 0.07],
  elite: ['#dfe4ea', 0.075],
  boss: ['#ffc23a', 0.09],
};

/** Enemy token: a lit medallion whose rim shows the tier. */
export function enemySprite(def: EnemyDef, size: number): HTMLCanvasElement {
  const s = Math.round(size);
  return cached(`en|${def.id}|${def.icon}|${def.color}|${def.level}|${s}`, s, s, (ctx) => {
    const c = s / 2;
    const [ring, rw] = TIER_RING[def.level];
    const base = def.color ?? '#c84040';
    // Spikes / notches stick out behind the disc.
    const teeth = def.level === 'boss' ? 12 : def.level === 'elite' ? 4 : 0;
    const R = teeth ? c * 0.86 : c - 1;
    ctx.fillStyle = ring;
    for (let i = 0; i < teeth; i++) {
      const a = (i / teeth) * Math.PI * 2 + Math.PI / 4;
      const w = def.level === 'boss' ? 0.13 : 0.2;
      ctx.beginPath();
      ctx.moveTo(c + Math.cos(a - w) * R * 0.97, c + Math.sin(a - w) * R * 0.97);
      ctx.lineTo(c + Math.cos(a) * (c - 0.5), c + Math.sin(a) * (c - 0.5));
      ctx.lineTo(c + Math.cos(a + w) * R * 0.97, c + Math.sin(a + w) * R * 0.97);
      ctx.fill();
    }
    const g = ctx.createRadialGradient(c * 0.72, c * 0.5, s * 0.03, c, c, R);
    g.addColorStop(0, shade(base, 1.35));
    g.addColorStop(0.5, shade(base, 0.78));
    g.addColorStop(1, shade(base, 0.22));
    ctx.beginPath();
    ctx.arc(c, c, R, 0, Math.PI * 2);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.save();
    ctx.clip();
    const ref = enemyIcon(def);
    if (isGameIcon(ref)) {
      const p = s * 0.23;
      ctx.globalAlpha = 0.5;
      drawIcon(ctx, ref, p + s * 0.02, p + s * 0.035, s - p * 2, s - p * 2, '#000000');
      ctx.globalAlpha = 1;
      drawIcon(ctx, ref, p, p, s - p * 2, s - p * 2, '#fff4f0');
    } else drawIcon(ctx, ref, 0, 0, s, s);
    ctx.restore();
    ctx.beginPath();
    ctx.arc(c, c, R - (s * rw) / 2, 0, Math.PI * 2);
    ctx.lineWidth = s * rw;
    ctx.strokeStyle = ring;
    ctx.stroke();
    // Inner groove and a rim light on the lit side.
    ctx.beginPath();
    ctx.arc(c, c, R - s * rw - 0.5, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(1, s * 0.02);
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c, c, R - s * 0.02, Math.PI * 1.05, Math.PI * 1.6);
    ctx.lineWidth = Math.max(1, s * 0.03);
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.stroke();
  });
}

/** Four-point impact flash with a hot core. */
export function impactSprite(color: string, r: number): HTMLCanvasElement {
  const R = Math.max(4, Math.round(r));
  return cachedPlain(`impact|${color}|${R}`, R * 2, R * 2, (ctx) => {
    const g = ctx.createRadialGradient(R, R, 0, R, R, R * 0.6);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.3, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, R * 2, R * 2);
    ctx.translate(R, R);
    for (let i = 0; i < 4; i++) {
      const len = i % 2 ? R * 0.62 : R;
      const w = R * 0.1;
      ctx.rotate(Math.PI / 2);
      const s = ctx.createLinearGradient(0, 0, len, 0);
      s.addColorStop(0, '#ffffff');
      s.addColorStop(0.4, color);
      s.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = s;
      ctx.beginPath();
      ctx.moveTo(0, -w);
      ctx.lineTo(len, 0);
      ctx.lineTo(0, w);
      ctx.fill();
    }
  });
}

/** Soft smoke puff. */
export function smokeSprite(r: number): HTMLCanvasElement {
  const R = Math.max(4, Math.round(r));
  return cachedPlain(`smoke|${R}`, R * 2, R * 2, (ctx) => {
    for (const [x, y, k, a] of [
      [0, 0, 0.75, 0.5],
      [-0.28, 0.12, 0.5, 0.4],
      [0.3, 0.08, 0.52, 0.4],
      [0.05, -0.3, 0.5, 0.35],
    ]) {
      const cx = R + x * R;
      const cy = R + y * R;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * k);
      g.addColorStop(0, `rgba(120,126,136,${a})`);
      g.addColorStop(1, 'rgba(60,64,70,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, R * 2, R * 2);
    }
  });
}

/** Light rays for skill bursts. */
export function raysSprite(color: string, r: number): HTMLCanvasElement {
  const R = Math.max(6, Math.round(r));
  return cachedPlain(`rays|${color}|${R}`, R * 2, R * 2, (ctx) => {
    ctx.translate(R, R);
    const g = ctx.createRadialGradient(0, 0, R * 0.15, 0, 0, R);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const w = 0.05 + (i % 3) * 0.025;
      const len = R * (0.7 + (i % 4) * 0.1);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a - w) * len, Math.sin(a - w) * len);
      ctx.lineTo(Math.cos(a + w) * len, Math.sin(a + w) * len);
      ctx.fill();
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
