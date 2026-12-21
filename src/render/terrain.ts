import type { Grid } from '../core/grid';
import type { TileChar } from '../data/schema';
import { DEPTH, ELEVATION, type View } from './view';

/**
 * Static battlefield painting: floor, blocks, baked light and shadow. Runs once per map / layout
 * into the renderer's stage canvas, so it can afford detail that would be far too slow per frame.
 *
 * Light comes from the upper left: raised blocks get a bright lip, and cast shadow to the right and
 * towards the viewer. Gates spill coloured light onto the tiles around them.
 */
type Ctx = CanvasRenderingContext2D;

const TOP: Record<TileChar, [string, string]> = {
  '.': ['#525966', '#434954'],
  '=': ['#343942', '#2c3038'],
  S: ['#3b2225', '#2c1a1c'],
  G: ['#1d2c40', '#182333'],
  '^': ['#8390a0', '#66717f'],
  '#': ['#1c1f24', '#16181c'],
};

/** Stable per-tile pseudo-random in [0, 1): the same map always looks the same. */
function hash(x: number, y: number, k: number): number {
  let h = Math.imul(x + 11, 374761393) ^ Math.imul(y + 7, 668265263) ^ Math.imul(k + 3, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

let grain: HTMLCanvasElement | null = null;
/** Fine monochrome noise; takes the plastic look off flat gradients. */
function grainTile(): HTMLCanvasElement {
  if (grain) return grain;
  const n = 160;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d')!;
  const d = g.createImageData(n, n);
  for (let i = 0; i < n * n; i++) {
    const v = hash(i % n, Math.floor(i / n), 99);
    d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = v > 0.5 ? 255 : 0;
    d.data[i * 4 + 3] = Math.abs(v - 0.5) * 17;
  }
  g.putImageData(d, 0, 0);
  return (grain = c);
}

function vGrad(g: Ctx, y0: number, y1: number, a: string, b: string): CanvasGradient {
  const gr = g.createLinearGradient(0, y0, 0, y1);
  gr.addColorStop(0, a);
  gr.addColorStop(1, b);
  return gr;
}

export function paintStage(g: Ctx, grid: Grid, v: View): void {
  const { width: W, height: H, tile: t, depth: d } = v;
  const x0 = v.sx(0);
  const y0 = v.sy(0);
  const mapW = grid.width * t;
  const mapH = grid.height * d;

  // Surrounding deck: large plates that fade into the dark.
  g.fillStyle = '#0a0b0d';
  g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(150,170,195,0.05)';
  g.lineWidth = Math.max(1, t * 0.02);
  g.beginPath();
  const px = t * 3;
  const py = d * 3;
  for (let x = x0 - Math.ceil(x0 / px) * px; x < W; x += px) {
    g.moveTo(x, 0);
    g.lineTo(x, H);
  }
  for (let y = y0 - Math.ceil(y0 / py) * py; y < H; y += py) {
    g.moveTo(0, y);
    g.lineTo(W, y);
  }
  g.stroke();
  const pool = g.createRadialGradient(x0 + mapW / 2, y0 + mapH * 0.45, 0, x0 + mapW / 2, y0 + mapH * 0.45, Math.max(mapW, mapH) * 0.85);
  pool.addColorStop(0, 'rgba(96,112,134,0.30)');
  pool.addColorStop(1, 'rgba(96,112,134,0)');
  g.fillStyle = pool;
  g.fillRect(0, 0, W, H);

  // The map is a slab: soft shadow below it, then a thick front edge.
  g.save();
  g.shadowColor = 'rgba(0,0,0,0.9)';
  g.shadowBlur = t * 0.7;
  g.shadowOffsetY = t * 0.35;
  g.fillStyle = '#0d0e10';
  g.fillRect(x0, y0, mapW, mapH + t * 0.18);
  g.restore();
  g.fillStyle = vGrad(g, y0 + mapH, y0 + mapH + t * 0.2, '#15171a', '#08090a');
  g.fillRect(x0, y0 + mapH, mapW, t * 0.2);

  for (let y = 0; y < grid.height; y++) for (let x = 0; x < grid.width; x++) paintTile(g, grid, v, x, y);

  // Coloured light spilling from the gates.
  g.save();
  g.globalCompositeOperation = 'lighter';
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const ch = grid.tile(x, y);
      if (ch !== 'S' && ch !== 'G') continue;
      const cx = v.sx(x + 0.5);
      const cy = v.sy(y + 0.5);
      const rgb = ch === 'S' ? '255,60,70' : '50,150,255';
      g.save();
      g.translate(cx, cy);
      g.scale(1, DEPTH);
      const l = g.createRadialGradient(0, 0, 0, 0, 0, t * 2.4);
      l.addColorStop(0, `rgba(${rgb},0.34)`);
      l.addColorStop(0.4, `rgba(${rgb},0.12)`);
      l.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = l;
      g.fillRect(-t * 2.4, -t * 2.4, t * 4.8, t * 4.8);
      g.restore();
    }
  }
  g.restore();

  // Key light from the upper left, falloff to the lower right.
  g.save();
  g.beginPath();
  g.rect(x0, y0 - t * 0.5, mapW, mapH + t * 0.7);
  g.clip();
  const key = g.createLinearGradient(x0, y0, x0 + mapW * 0.8, y0 + mapH);
  key.addColorStop(0, 'rgba(255,244,220,0.11)');
  key.addColorStop(0.5, 'rgba(255,244,220,0)');
  key.addColorStop(1, 'rgba(0,4,12,0.26)');
  g.fillStyle = key;
  g.fillRect(x0, y0 - t * 0.5, mapW, mapH + t * 0.7);
  g.fillStyle = g.createPattern(grainTile(), 'repeat')!;
  g.fillRect(x0, y0 - t * 0.5, mapW, mapH + t * 0.7);
  g.restore();

  // Lens vignette.
  const vg = g.createRadialGradient(W / 2, H * 0.48, Math.min(W, H) * 0.42, W / 2, H * 0.48, Math.hypot(W, H) * 0.56);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.55)');
  g.fillStyle = vg;
  g.fillRect(0, 0, W, H);
}

function paintTile(g: Ctx, grid: Grid, v: View, x: number, y: number): void {
  const t = v.tile;
  const d = v.depth;
  const ch = grid.tile(x, y);
  const z = ELEVATION[ch];
  const X = v.sx(x);
  const Y = v.sy(y, z);
  const hz = z * t;
  const zAt = (cx: number, cy: number) => (grid.inBounds(cx, cy) ? ELEVATION[grid.tile(cx, cy)] : z);
  const same = (cx: number, cy: number) => !grid.inBounds(cx, cy) || grid.tile(cx, cy) === ch;
  const line = Math.max(1, t * 0.022);

  g.fillStyle = vGrad(g, Y, Y + d, TOP[ch][0], TOP[ch][1]);
  g.fillRect(X, Y, t, d);
  // Slight plate-to-plate variation.
  const tone = hash(x, y, 0) - 0.5;
  g.fillStyle = tone > 0 ? `rgba(255,255,255,${tone * 0.07})` : `rgba(0,0,0,${-tone * 0.16})`;
  g.fillRect(X, Y, t, d);

  if (ch === '#') wallTop(g, v, x, y, X, Y, same);
  else if (ch === '^') highlandTop(g, x, y, X, Y, t, d);
  else if (ch === '=') roadTop(g, X, Y, t, d);
  else if (ch === '.') groundTop(g, x, y, X, Y, t, d);

  // Shadow cast by taller blocks: contact shadow from the north, a wedge from the west.
  const north = zAt(x, y - 1) - z;
  if (north > 0) {
    const len = d * Math.min(0.95, 0.35 + north * 1.3);
    const s = g.createLinearGradient(0, Y, 0, Y + len);
    s.addColorStop(0, 'rgba(0,0,0,0.5)');
    s.addColorStop(0.35, 'rgba(0,0,0,0.18)');
    s.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = s;
    g.fillRect(X, Y, t, len);
  }
  const west = zAt(x - 1, y) - z;
  if (west > 0) {
    const len = t * Math.min(0.8, west * 1.7);
    const s = g.createLinearGradient(X, 0, X + len, 0);
    s.addColorStop(0, 'rgba(0,0,0,0.5)');
    s.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = s;
    g.beginPath();
    g.moveTo(X, Y);
    g.lineTo(X + len, Y + d * 0.28);
    g.lineTo(X + len, Y + d);
    g.lineTo(X, Y + d);
    g.fill();
  }
  if (zAt(x + 1, y) > z) {
    const s = g.createLinearGradient(X + t, 0, X + t * 0.86, 0);
    s.addColorStop(0, 'rgba(0,0,0,0.34)');
    s.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = s;
    g.fillRect(X + t * 0.86, Y, t * 0.14, d);
  }

  if (ch !== '#') {
    // Seams between plates.
    g.fillStyle = 'rgba(0,0,0,0.42)';
    g.fillRect(X, Y, line, d);
    g.fillRect(X, Y + d - line, t, line);
  }

  if (hz > 0) {
    // Lit lip along exposed edges.
    const lip = ch === '^' ? 'rgba(255,255,255,0.55)' : 'rgba(190,208,230,0.20)';
    g.fillStyle = lip;
    if (zAt(x, y - 1) < z) g.fillRect(X, Y, t, line);
    if (zAt(x - 1, y) < z) g.fillRect(X, Y, line * 1.2, d);
    if (zAt(x, y + 1) < z) {
      frontFace(g, ch, x, y, X, Y + d, t, hz);
      g.fillStyle = lip;
      g.fillRect(X, Y + d - line, t, line * 1.4);
    }
    if (zAt(x + 1, y) < z) {
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.fillRect(X + t - line * 1.4, Y, line * 1.4, d);
    }
  }
}

/** Corner brackets marking a deployable plate. */
function brackets(g: Ctx, X: number, Y: number, t: number, d: number, inset: number, len: number, color: string, w: number): void {
  const l = X + t * inset;
  const r = X + t * (1 - inset);
  const top = Y + d * inset;
  const b = Y + d * (1 - inset);
  const a = t * len;
  const e = d * len;
  g.strokeStyle = color;
  g.lineWidth = w;
  g.beginPath();
  g.moveTo(l, top + e);
  g.lineTo(l, top);
  g.lineTo(l + a, top);
  g.moveTo(r - a, top);
  g.lineTo(r, top);
  g.lineTo(r, top + e);
  g.moveTo(r, b - e);
  g.lineTo(r, b);
  g.lineTo(r - a, b);
  g.moveTo(l + a, b);
  g.lineTo(l, b);
  g.lineTo(l, b - e);
  g.stroke();
}

function groundTop(g: Ctx, x: number, y: number, X: number, Y: number, t: number, d: number): void {
  g.fillStyle = 'rgba(255,255,255,0.028)';
  g.fillRect(X + t * 0.1, Y + d * 0.1, t * 0.8, d * 0.8);
  brackets(g, X, Y, t, d, 0.1, 0.16, 'rgba(255,255,255,0.20)', Math.max(1, t * 0.022));
  const k = hash(x, y, 1);
  if (k < 0.16) {
    // Drain grate.
    g.fillStyle = 'rgba(0,0,0,0.34)';
    for (let i = 0; i < 4; i++) g.fillRect(X + t * 0.34, Y + d * (0.36 + i * 0.08), t * 0.32, Math.max(1, d * 0.035));
  } else if (k < 0.42) {
    // Scuffs.
    g.strokeStyle = 'rgba(0,0,0,0.20)';
    g.lineWidth = Math.max(1, t * 0.016);
    g.beginPath();
    for (let i = 0; i < 3; i++) {
      const sx = X + t * (0.2 + hash(x, y, 10 + i) * 0.5);
      const sy = Y + d * (0.25 + hash(x, y, 20 + i) * 0.5);
      g.moveTo(sx, sy);
      g.lineTo(sx + t * 0.16, sy - d * 0.08);
    }
    g.stroke();
  }
}

function roadTop(g: Ctx, X: number, Y: number, t: number, d: number): void {
  g.save();
  g.beginPath();
  g.rect(X, Y, t, d);
  g.clip();
  g.strokeStyle = 'rgba(255,255,255,0.045)';
  g.lineWidth = Math.max(1, t * 0.05);
  g.beginPath();
  for (let k = -d; k < t; k += t * 0.2) {
    g.moveTo(X + k, Y + d);
    g.lineTo(X + k + d, Y);
  }
  g.stroke();
  g.restore();
}

function highlandTop(g: Ctx, x: number, y: number, X: number, Y: number, t: number, d: number): void {
  // Raised inner plate with chamfered corners.
  const m = 0.11;
  const c = 0.13;
  const l = X + t * m;
  const r = X + t * (1 - m);
  const top = Y + d * m;
  const b = Y + d * (1 - m);
  g.beginPath();
  g.moveTo(l + t * c, top);
  g.lineTo(r, top);
  g.lineTo(r, b - d * c);
  g.lineTo(r - t * c, b);
  g.lineTo(l, b);
  g.lineTo(l, top + d * c);
  g.closePath();
  g.fillStyle = vGrad(g, top, b, 'rgba(255,255,255,0.13)', 'rgba(255,255,255,0.03)');
  g.fill();
  g.strokeStyle = 'rgba(16,20,26,0.38)';
  g.lineWidth = Math.max(1, t * 0.02);
  g.stroke();
  const bolt = Math.max(1, t * 0.032);
  g.fillStyle = 'rgba(16,20,26,0.5)';
  for (const [bx, by] of [
    [0.055, 0.06],
    [0.945, 0.06],
    [0.055, 0.94],
    [0.945, 0.94],
  ]) {
    g.beginPath();
    g.arc(X + t * bx, Y + d * by, bolt, 0, Math.PI * 2);
    g.fill();
  }
  if (hash(x, y, 2) < 0.2) {
    // Stencilled diagonal marks.
    g.fillStyle = 'rgba(16,20,26,0.24)';
    for (let i = 0; i < 3; i++) {
      const sx = X + t * (0.6 + i * 0.075);
      g.beginPath();
      g.moveTo(sx, Y + d * 0.8);
      g.lineTo(sx + t * 0.035, Y + d * 0.8);
      g.lineTo(sx + t * 0.085, Y + d * 0.7);
      g.lineTo(sx + t * 0.05, Y + d * 0.7);
      g.fill();
    }
  }
}

function wallTop(g: Ctx, v: View, x: number, y: number, X: number, Y: number, same: (x: number, y: number) => boolean): void {
  const t = v.tile;
  const d = v.depth;
  g.strokeStyle = 'rgba(0,0,0,0.5)';
  g.lineWidth = Math.max(1, t * 0.02);
  // 2 × 2 roof panels: only every other seam, so walls read as mass rather than as tiles.
  g.beginPath();
  if (same(x - 1, y) && x % 2 === 0) {
    g.moveTo(X, Y);
    g.lineTo(X, Y + d);
  }
  if (same(x, y - 1) && y % 2 === 0) {
    g.moveTo(X, Y);
    g.lineTo(X + t, Y);
  }
  g.stroke();
  const k = hash(x, y, 3);
  if (k < 0.14) {
    // Vent.
    g.fillStyle = 'rgba(0,0,0,0.42)';
    g.fillRect(X + t * 0.24, Y + d * 0.26, t * 0.52, d * 0.48);
    g.fillStyle = 'rgba(180,200,225,0.07)';
    for (let i = 0; i < 5; i++) g.fillRect(X + t * 0.27, Y + d * (0.31 + i * 0.09), t * 0.46, Math.max(1, d * 0.03));
  } else if (k < 0.2) {
    // Beacon light.
    g.fillStyle = 'rgba(255,196,90,0.8)';
    g.fillRect(X + t * 0.47, Y + d * 0.46, t * 0.06, d * 0.07);
    const l = g.createRadialGradient(X + t / 2, Y + d / 2, 0, X + t / 2, Y + d / 2, t * 0.4);
    l.addColorStop(0, 'rgba(255,196,90,0.22)');
    l.addColorStop(1, 'rgba(255,196,90,0)');
    g.fillStyle = l;
    g.fillRect(X, Y, t, d);
  }
}

function frontFace(g: Ctx, ch: TileChar, x: number, y: number, X: number, Y: number, t: number, hz: number): void {
  g.fillStyle = ch === '^' ? vGrad(g, Y, Y + hz, '#3d4550', '#20242a') : vGrad(g, Y, Y + hz, '#17191d', '#0c0d0f');
  g.fillRect(X, Y, t, hz);
  if (ch === '^' && hash(x, y, 4) < 0.3) {
    // Hazard strip.
    const sy = Y + hz * 0.3;
    const sh = hz * 0.34;
    g.save();
    g.beginPath();
    g.rect(X + t * 0.12, sy, t * 0.76, sh);
    g.clip();
    g.fillStyle = 'rgba(255,205,60,0.55)';
    for (let k = 0; k < t; k += sh * 1.5) {
      g.beginPath();
      g.moveTo(X + k, sy + sh);
      g.lineTo(X + k + sh * 0.75, sy + sh);
      g.lineTo(X + k + sh * 1.5, sy);
      g.lineTo(X + k + sh * 0.75, sy);
      g.fill();
    }
    g.restore();
  } else {
    g.fillStyle = 'rgba(0,0,0,0.26)';
    for (let i = 1; i < 4; i++) g.fillRect(X + (t * i) / 4, Y + hz * 0.25, Math.max(1, t * 0.018), hz * 0.55);
  }
  g.fillStyle = 'rgba(0,0,0,0.4)';
  g.fillRect(X, Y + hz - Math.max(1, hz * 0.12), t, Math.max(1, hz * 0.12));
}
