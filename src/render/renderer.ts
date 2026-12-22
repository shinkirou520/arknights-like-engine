import type { Battle } from '../core/battle';
import type { Cell, Grid } from '../core/grid';
import type { Waypoint } from '../core/pathfinding';
import { parseRange, rangeCells } from '../core/range';
import type { EnemyUnit, OperatorUnit, Projectile } from '../core/units';
import type { Direction, OperatorDef } from '../data/schema';
import type { Body, Fx } from './fx';
import { enemySprite, glowSprite, haloSprite, iconSprite, operatorSprite, skillSprite, STANDEE_RATIO, tintSprite } from './sprites';
import { paintStage } from './terrain';
import { KIND_COLOR, THEME } from './theme';
import { DEPTH, ELEVATION, playBounds, View, type Pad } from './view';

export interface Overlay {
  /** Tiles to tint green (valid deploy spots). */
  highlight?: Cell[];
  /** Operator being placed. `dir` null = still choosing a tile. */
  ghost?: { def: OperatorDef; x: number; y: number; dir: Direction | null; valid: boolean };
  selectedUid?: number;
  /** Enemy whose route is previewed (simulator inspection). */
  selectedEnemyUid?: number;
  /** Tile under the pointer (hover feedback). */
  hover?: Cell | null;
  /** Bullet-time: dim the map so highlights and units stand out. */
  focus?: boolean;
  /** Route previews (editor). */
  paths?: { path: Waypoint[]; color: string; dashed?: boolean }[];
}

const DIR_VEC: Record<Direction, [number, number]> = { right: [1, 0], down: [0, 1], left: [-1, 0], up: [0, -1] };

/** One entry of the painter's-order draw list (reused between frames: no per-frame closures). */
interface DrawItem {
  y: number;
  op: OperatorUnit | null;
  en: EnemyUnit | null;
}

interface Gate {
  x: number;
  y: number;
  spawn: boolean;
}

/** Standee width in tiles. */
const OP_W = 0.7;
const OP_H = OP_W * STANDEE_RATIO;

/** What the renderer remembers about a unit between frames. */
interface Seen extends Body {
  frame: number;
  /** HP ratio of the pale bar that drains after a hit. */
  lag: number;
  /** Canvas x and top of the body, for the bars and markers drawn in the second pass. */
  cx: number;
  top: number;
}

const rangeOffsets = new WeakMap<OperatorDef, Cell[]>();
const offsetsOf = (def: OperatorDef) => {
  let r = rangeOffsets.get(def);
  if (!r) rangeOffsets.set(def, (r = parseRange(def.range)));
  return r;
};

/**
 * Canvas renderer for battles and map previews.
 *
 * Per frame it only draws what moves: the background, terrain and their shadows live in one cached
 * "stage" canvas; glows, halos, tints and status icons are cached sprites (no per-frame gradients or
 * shadowBlur); the painter's sort reuses one list.
 */
export class Renderer {
  readonly ctx: CanvasRenderingContext2D;
  readonly view = new View();
  /** Max device-pixel ratio for the backing store (quality setting). */
  maxDpr = 2;
  private stage: HTMLCanvasElement | null = null;
  private stageKey = '';
  private stageRows: string[] | null = null;
  private stageRowsKey = '';
  private vignette: HTMLCanvasElement | null = null;
  private trails = new Map<number, number[]>();
  private gates = new WeakMap<Grid, Gate[]>();
  private drawList: DrawItem[] = [];
  private seen = new Map<number, Seen>();
  private frameNo = 0;
  /** Fx time elapsed since the previous frame (for draining HP bars). */
  private dt = 0;
  private lastNow = 0;
  /** Drifting dust in the light; off at low quality. */
  ambient = true;

  /** Last drawn body of a unit, for departure animations. */
  readonly bodyOf = (uid: number): Body | undefined => this.seen.get(uid);

  constructor(readonly canvas: HTMLCanvasElement) {
    // Opaque: every frame paints the whole canvas, and the compositor can skip blending it.
    this.ctx = canvas.getContext('2d', { alpha: false })!;
  }

  /** Fit the whole map to the canvas' current CSS size (reads layout; for editor and previews). */
  layout(grid: Grid, pad?: Pad): void {
    this.view.layout(this.canvas, grid.width, grid.height, pad);
  }

  /**
   * Fit the playable part of the map to a known CSS size (from a ResizeObserver), without forcing
   * layout. The outer walls may extend beyond `pad`, under the HUD.
   */
  layoutTo(grid: Grid, cssW: number, cssH: number, pad?: Pad): void {
    this.view.layoutSize(this.canvas, cssW, cssH, playBounds(grid), pad, this.maxDpr);
  }

  /** CSS-pixel right / bottom edge of the playable area. */
  playableRight(grid: Grid): number {
    return this.view.css(this.view.sx(playBounds(grid).x1));
  }

  playableBottom(grid: Grid): number {
    return this.view.css(this.view.sy(playBounds(grid).y1));
  }

  cellAt(cssX: number, cssY: number, grid: Grid): Cell | null {
    return this.view.cellAt(cssX, cssY, grid);
  }

  /** Elevation of the tile under a world point. */
  zAt(grid: Grid, x: number, y: number): number {
    return ELEVATION[grid.tile(Math.floor(x), Math.floor(y))];
  }

  /** CSS-pixel position of an operator's standee centre (for DOM overlays). */
  operatorScreen(grid: Grid, op: { x: number; y: number }): { x: number; y: number; size: number } {
    const v = this.view;
    const z = ELEVATION[grid.tile(op.x, op.y)];
    return { x: v.css(v.sx(op.x + 0.5)), y: v.css(v.sy(op.y + 0.5, z) - v.tile * OP_H * 0.42), size: v.css(v.tile * OP_W) };
  }

  /** CSS-pixel centre and radius of an enemy token (hit-testing, DOM overlays). */
  enemyScreen(e: EnemyUnit, alpha = 1): { x: number; y: number; r: number } {
    const v = this.view;
    const s = enemySize(e, v.tile);
    const x = e.prevX + (e.x - e.prevX) * alpha;
    const y = e.prevY + (e.y - e.prevY) * alpha;
    return { x: v.css(v.sx(x)), y: v.css(v.sy(y) - (e.flying ? v.tile * 0.42 : 0) - s * 0.45), r: v.css(s) * 0.5 };
  }

  /** Map only (editor / previews). */
  drawMap(grid: Grid, rows: string[], time = 0): void {
    const { ctx } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.stageFor(grid, rows), 0, 0);
    this.drawGates(grid, time);
  }

  /** Background + terrain, repainted only when the map or the layout changes. */
  private stageFor(grid: Grid, rows: string[]): HTMLCanvasElement {
    const v = this.view;
    if (rows !== this.stageRows) {
      this.stageRows = rows;
      const k = rows.join('|');
      if (k !== this.stageRowsKey) {
        this.stageRowsKey = k;
        this.stageKey = '';
      }
    }
    const key = `${v.tile}:${v.ox},${v.oy}:${v.width}x${v.height}`;
    if (key !== this.stageKey || !this.stage) {
      const c = this.stage ?? document.createElement('canvas');
      c.width = v.width;
      c.height = v.height;
      const g = c.getContext('2d', { alpha: false })!;
      paintStage(g, grid, v);
      this.stage = c;
      this.stageKey = key;
    }
    return this.stage;
  }

  private gateList(grid: Grid): Gate[] {
    let list = this.gates.get(grid);
    if (!list) {
      list = [];
      for (let y = 0; y < grid.height; y++) {
        for (let x = 0; x < grid.width; x++) {
          const ch = grid.tile(x, y);
          if (ch === 'S' || ch === 'G') list.push({ x, y, spawn: ch === 'S' });
        }
      }
      this.gates.set(grid, list);
    }
    return list;
  }

  /** Gates: floor glow, frame, glyph and a curtain of light standing on the back edge. */
  private drawGates(grid: Grid, time: number): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    const d = v.depth;
    for (const { x, y, spawn } of this.gateList(grid)) {
      const X = v.sx(x);
      const Y = v.sy(y);
      const cx = X + t / 2;
      const cy = Y + d / 2;
      const color = spawn ? THEME.spawnStroke : THEME.goalStroke;
      const rgb = spawn ? 'rgb(255,77,87)' : 'rgb(63,169,245)';
      const pulse = 0.5 + 0.5 * Math.sin(time * 2.4 + x + y);
      const m = t * 0.1;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.3 + pulse * 0.16;
      ctx.drawImage(glowSprite(rgb, t * 0.8, 0), cx - t * 0.8, cy - d * 0.8, t * 1.6, d * 1.6);
      ctx.globalAlpha = 0.34 + pulse * 0.14;
      ctx.drawImage(curtainSprite(rgb, t), X + m, Y + m * DEPTH - t * 0.62, t - m * 2, t * 0.62);
      // Bright line sweeping up through the curtain.
      const sweep = (time * 0.55 + x * 0.37) % 1;
      ctx.globalAlpha = (1 - sweep) * 0.55;
      ctx.fillStyle = color;
      ctx.fillRect(X + m, Y + m * DEPTH - t * 0.6 * sweep, t - m * 2, Math.max(1, t * 0.018));
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.5, t * 0.045);
      ctx.strokeRect(X + m, Y + m * DEPTH, t - 2 * m, d - 2 * m * DEPTH);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, DEPTH);
      ctx.fillStyle = color;
      if (spawn) {
        // Warning diamond.
        ctx.globalAlpha = 0.75 + pulse * 0.25;
        ctx.rotate(Math.PI / 4);
        const r = t * 0.17;
        ctx.lineWidth = Math.max(1.5, t * 0.04);
        ctx.strokeRect(-r, -r, r * 2, r * 2);
        ctx.fillRect(-r * 0.45, -r * 0.45, r * 0.9, r * 0.9);
      } else {
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = Math.max(1.5, t * 0.035);
        ctx.rotate(time * 0.5);
        const r = t * (0.2 + pulse * 0.015);
        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          ctx.arc(0, 0, r, (i * Math.PI * 2) / 3, (i * Math.PI * 2) / 3 + 1.5);
          ctx.stroke();
        }
        ctx.rotate(-time * 0.5 + Math.PI / 4);
        ctx.fillRect(-t * 0.055, -t * 0.055, t * 0.11, t * 0.11);
      }
      ctx.restore();
    }
  }

  /**
   * Mark a set of tiles: translucent fill plus one outline around the whole area (not around every
   * tile), at each tile's elevation.
   */
  highlightCells(grid: Grid, cells: Cell[], fill: string, stroke: string, pulse = 0, each = false): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    const d = v.depth;
    const set = new Set<number>();
    for (const c of cells) if (grid.inBounds(c.x, c.y)) set.add(c.y * 1024 + c.x);
    ctx.save();
    ctx.globalAlpha = 0.72 + pulse * 0.28;
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(1.5, t * 0.035);
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (const k of set) {
      const x = k % 1024;
      const y = Math.floor(k / 1024);
      ctx.rect(v.sx(x) + 1, v.sy(y, ELEVATION[grid.tile(x, y)]) + 1, t - 2, d - 2);
    }
    ctx.fill();
    ctx.beginPath();
    for (const k of set) {
      const x = k % 1024;
      const y = Math.floor(k / 1024);
      const l = v.sx(x) + 1.5;
      const top = v.sy(y, ELEVATION[grid.tile(x, y)]) + 1.5;
      const r = l + t - 3;
      const b = top + d - 3;
      if (each) {
        // Separate targets (deploy spots): corner brackets on each.
        const a = t * 0.2;
        const e = d * 0.2;
        ctx.moveTo(l, top + e);
        ctx.lineTo(l, top);
        ctx.lineTo(l + a, top);
        ctx.moveTo(r - a, top);
        ctx.lineTo(r, top);
        ctx.lineTo(r, top + e);
        ctx.moveTo(r, b - e);
        ctx.lineTo(r, b);
        ctx.lineTo(r - a, b);
        ctx.moveTo(l + a, b);
        ctx.lineTo(l, b);
        ctx.lineTo(l, b - e);
        continue;
      }
      if (!set.has(k - 1024)) ctx.moveTo(l, top), ctx.lineTo(r, top);
      if (!set.has(k + 1024)) ctx.moveTo(l, b), ctx.lineTo(r, b);
      if (!set.has(k - 1)) ctx.moveTo(l, top), ctx.lineTo(l, b);
      if (!set.has(k + 1)) ctx.moveTo(r, top), ctx.lineTo(r, b);
    }
    ctx.stroke();
    ctx.restore();
  }

  drawPath(path: Waypoint[], color: string, dashed = true, from = 0): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    if (path.length - from < 2) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, t * 0.06);
    ctx.lineJoin = 'round';
    if (dashed) ctx.setLineDash([t * 0.18, t * 0.12]);
    ctx.beginPath();
    for (let i = from; i < path.length; i++) {
      const w = path[i];
      if (i === from) ctx.moveTo(v.sx(w.x), v.sy(w.y));
      else ctx.lineTo(v.sx(w.x), v.sy(w.y));
    }
    ctx.stroke();
    ctx.setLineDash([]);
    const last = path[path.length - 1];
    const prev = path[path.length - 2];
    ctx.translate(v.sx(last.x), v.sy(last.y));
    ctx.rotate(Math.atan2((last.y - prev.y) * DEPTH, last.x - prev.x));
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(t * 0.15, 0);
    ctx.lineTo(-t * 0.12, -t * 0.12);
    ctx.lineTo(-t * 0.12, t * 0.12);
    ctx.fill();
    ctx.restore();
  }

  /** Route preview with dashes flowing towards the goal (stage select backdrop). */
  drawFlow(path: Waypoint[], color: string, time: number): void {
    if (path.length < 2) return;
    const { ctx, view: v } = this;
    const t = v.tile;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.beginPath();
    path.forEach((w, i) => (i ? ctx.lineTo(v.sx(w.x), v.sy(w.y)) : ctx.moveTo(v.sx(w.x), v.sy(w.y))));
    ctx.globalAlpha = 0.14;
    ctx.lineWidth = t * 0.16;
    ctx.stroke();
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = Math.max(1.5, t * 0.045);
    ctx.setLineDash([t * 0.22, t * 0.3]);
    ctx.lineDashOffset = -time * t * 0.7;
    ctx.stroke();
    ctx.restore();
  }

  /** One full battle frame. `alpha` interpolates moving things between ticks; `time` drives animation. */
  render(b: Battle, alpha: number, overlay: Overlay, fx: Fx, time: number): void {
    const { ctx, view: v, canvas } = this;
    this.frameNo++;
    this.dt = Math.max(0, Math.min(0.1, fx.now - this.lastNow));
    this.lastNow = fx.now;
    let ox = 0;
    let oy = 0;
    if (fx.shake > 0) {
      ox = Math.round((Math.random() - 0.5) * v.tile * 0.12 * fx.shake);
      oy = Math.round((Math.random() - 0.5) * v.tile * 0.12 * fx.shake);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (ox || oy) {
      ctx.fillStyle = THEME.background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(this.stageFor(b.grid, b.level.tiles), ox, oy);
    ctx.setTransform(1, 0, 0, 1, ox, oy);
    this.drawGates(b.grid, time);

    if (overlay.focus) {
      ctx.fillStyle = 'rgba(4,6,10,0.40)';
      ctx.fillRect(-20, -20, canvas.width + 40, canvas.height + 40);
    }
    const pulse = 0.5 + 0.5 * Math.sin(time * 5);
    if (overlay.highlight) this.highlightCells(b.grid, overlay.highlight, THEME.deployable, THEME.deployableStroke, pulse, true);
    let selected: OperatorUnit | undefined;
    if (overlay.selectedUid !== undefined) for (const o of b.operators) if (o.uid === overlay.selectedUid) selected = o;
    if (selected) this.highlightCells(b.grid, selected.cells, THEME.range, THEME.rangeStroke);
    const g = overlay.ghost;
    if (g?.dir) this.highlightCells(b.grid, rangeCells(offsetsOf(g.def), { x: g.x, y: g.y }, g.dir), THEME.range, THEME.rangeStroke);
    for (const p of overlay.paths ?? []) this.drawPath(p.path, p.color, p.dashed);
    if (overlay.selectedEnemyUid !== undefined) {
      const e = b.enemies.find((x) => x.uid === overlay.selectedEnemyUid);
      if (e) this.drawEnemyRoute(e, alpha);
    }
    if (overlay.hover && !g) this.drawHover(b.grid, overlay.hover);

    // Painter's order: further back (smaller y) first; flyers after ground units in the same row.
    const list = this.drawList;
    let n = 0;
    const item = (): DrawItem => (list[n] ??= { y: 0, op: null, en: null });
    for (const op of b.operators) {
      const it = item();
      it.y = op.y + 0.5;
      it.op = op;
      it.en = null;
      n++;
    }
    for (const e of b.enemies) {
      const it = item();
      it.y = e.prevY + (e.y - e.prevY) * alpha + (e.flying ? 0.05 : 0);
      it.op = null;
      it.en = e;
      n++;
    }
    list.length = n;
    list.sort(byDepth);
    for (const it of list) {
      if (it.op) this.drawOperator(b, it.op, it.op === selected, fx, time);
      else if (it.en) this.drawEnemy(it.en, alpha, fx, time, it.en.uid === overlay.selectedEnemyUid, b.status === 'running');
    }
    // Bars and markers go on top of every body, so a unit in front never hides them.
    for (const it of list) {
      if (it.op) this.drawOperatorBars(b, it.op, time);
      else if (it.en) this.drawEnemyBars(it.en, it.en.uid === overlay.selectedEnemyUid, time);
    }

    if (this.seen.size > n) for (const [uid, s] of this.seen) if (s.frame < this.frameNo) this.seen.delete(uid);
    if (g) this.drawGhost(b.grid, g, time);
    this.drawProjectiles(b, alpha);
    fx.draw(ctx, v);
    if (this.ambient) this.drawMotes(time);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    if (fx.leakFlash > 0) {
      ctx.globalAlpha = Math.min(1, fx.leakFlash * 0.6);
      ctx.drawImage(this.vignetteFor(), 0, 0);
      ctx.globalAlpha = 1;
    }
  }

  /** Red edge vignette for leaks, painted once per canvas size. */
  private vignetteFor(): HTMLCanvasElement {
    const { width: w, height: h } = this.canvas;
    let c = this.vignette;
    if (!c || c.width !== w || c.height !== h) {
      c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d')!;
      const grad = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.7);
      grad.addColorStop(0, 'rgba(234,74,80,0)');
      grad.addColorStop(1, 'rgba(234,74,80,1)');
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
      this.vignette = c;
    }
    return c;
  }

  private drawHover(grid: Grid, c: Cell): void {
    if (!grid.inBounds(c.x, c.y)) return;
    const { ctx, view: v } = this;
    const t = v.tile;
    const z = ELEVATION[grid.tile(c.x, c.y)];
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = Math.max(1, t * 0.03);
    ctx.strokeRect(v.sx(c.x) + 1.5, v.sy(c.y, z) + 1.5, t - 3, v.depth - 3);
  }

  /** Remaining route of an inspected enemy (from its current position to the goal). */
  private drawEnemyRoute(e: EnemyUnit, alpha: number): void {
    if (e.next >= e.path.length) return;
    const { ctx, view: v } = this;
    const t = v.tile;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,107,107,0.75)';
    ctx.lineWidth = Math.max(2, t * 0.05);
    ctx.lineJoin = 'round';
    ctx.setLineDash([t * 0.14, t * 0.1]);
    ctx.beginPath();
    ctx.moveTo(v.sx(e.prevX + (e.x - e.prevX) * alpha), v.sy(e.prevY + (e.y - e.prevY) * alpha));
    for (let i = e.next; i < e.path.length; i++) ctx.lineTo(v.sx(e.path[i].x), v.sy(e.path[i].y));
    ctx.stroke();
    ctx.restore();
  }

  /** Dust drifting through the light: positions are a pure function of time, so there is no state. */
  private drawMotes(time: number): void {
    const { ctx, view: v } = this;
    const W = v.width;
    const H = v.height;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 26; i++) {
      const a = (i * 0.618034) % 1;
      const b = (i * 0.754877) % 1;
      const speed = 0.006 + a * 0.012;
      const x = ((a + time * speed) % 1.1) - 0.05;
      const y = (((b - time * speed * 0.6) % 1) + 1) % 1;
      const r = v.dpr * (1.2 + b * 2.6);
      ctx.globalAlpha = 0.1 + 0.16 * (0.5 + 0.5 * Math.sin(time * (0.6 + a) + i));
      ctx.drawImage(glowSprite('rgb(190,210,235)', 8, 0.2), x * W - r, y * H - r, r * 2, r * 2);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  /** Remember how a unit was drawn (departure animation, draining HP bar). */
  private remember(uid: number, sprite: HTMLCanvasElement, x: number, y: number, z: number, w: number, h: number, ratio: number): Seen {
    let s = this.seen.get(uid);
    if (!s) this.seen.set(uid, (s = { sprite, x, y, z, w, h, frame: 0, lag: ratio, cx: 0, top: 0 }));
    s.sprite = sprite;
    s.x = x;
    s.y = y;
    s.z = z;
    s.w = w;
    s.h = h;
    s.frame = this.frameNo;
    s.lag = ratio >= s.lag ? ratio : Math.max(ratio, s.lag - Math.max(0.25, (s.lag - ratio) * 4) * this.dt);
    return s;
  }

  /** HP / SP bar. `lag` draws the recently lost part in pale red, `extra` a shield on top. */
  private bar(x: number, y: number, w: number, h: number, ratio: number, color: string, lag = 0, extra = 0): void {
    const { ctx } = this;
    ctx.fillStyle = THEME.barBack;
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    const r = ratio > 1 ? 1 : ratio < 0 ? 0 : ratio;
    if (lag > r) {
      ctx.fillStyle = 'rgba(255,214,200,0.85)';
      ctx.fillRect(x + w * r, y, w * (Math.min(1, lag) - r), h);
    }
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w * r, h);
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.fillRect(x, y, w * r, Math.max(1, h * 0.3));
    if (extra > 0) {
      ctx.fillStyle = THEME.shield;
      ctx.fillRect(x + w * r, y, w * Math.min(1 - r, extra), h);
      if (r + extra > 1) {
        ctx.globalAlpha = 0.85;
        ctx.fillRect(x, y, w * Math.min(1, r + extra - 1), h * 0.45);
        ctx.globalAlpha = 1;
      }
    }
  }

  /** Soft contact shadow. */
  private shadow(x: number, y: number, r: number, alpha: number): void {
    const { ctx } = this;
    ctx.globalAlpha = alpha;
    ctx.drawImage(glowSprite('rgba(0,0,0,0.95)', 48, 0), x - r, y - r * 0.5, r * 2, r);
    ctx.globalAlpha = 1;
  }

  private drawOperator(b: Battle, op: OperatorUnit, selected: boolean, fx: Fx, time: number): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    const z = ELEVATION[b.grid.tile(op.x, op.y)];
    const pose = fx.pose(op.uid);
    const { dx: px, dy: py, lift, alpha } = pose;
    const gx = v.sx(op.px);
    const gy = v.sy(op.py, z);
    const X = gx + px * t;
    const Y = gy + py * v.depth + t * 0.06;
    const w = t * OP_W * pose.sx;
    // Slow breathing keeps idle units alive.
    const hgt = t * OP_H * pose.sy * (1 + Math.sin(time * 2.1 + op.uid * 1.7) * 0.012);
    const color = selected ? THEME.accent : 'rgba(255,255,255,0.85)';

    // Ground: shadow, base ring, facing marker, skill aura.
    this.shadow(gx, gy + t * 0.05, t * 0.52 * (1 - lift * 0.3), 0.85 * alpha);
    ctx.globalAlpha = 0.55 * alpha;
    ctx.strokeStyle = selected ? THEME.accent : (op.def.color ?? '#9aa4b0');
    ctx.lineWidth = Math.max(1, t * 0.028);
    ctx.beginPath();
    ctx.ellipse(gx, gy + t * 0.03, t * 0.42, t * 0.42 * DEPTH * 0.62, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = alpha;
    const [dx, dy] = DIR_VEC[op.dir];
    ctx.save();
    ctx.translate(gx + dx * t * 0.46, gy + dy * v.depth * 0.43);
    ctx.scale(1, DEPTH);
    ctx.rotate(Math.atan2(dy, dx));
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(t * 0.085, 0);
    ctx.lineTo(-t * 0.045, -t * 0.1);
    ctx.lineTo(-t * 0.01, 0);
    ctx.lineTo(-t * 0.045, t * 0.1);
    ctx.fill();
    ctx.restore();
    if (op.skillActive) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.5 + 0.12 * Math.sin(time * 6);
      ctx.drawImage(glowSprite('rgb(255,140,50)', t * 0.7, 0), gx - t * 0.7, gy - t * 0.42, t * 1.4, t * 0.84);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = THEME.skillActive;
      ctx.lineWidth = t * 0.04;
      ctx.setLineDash([t * 0.2, t * 0.12]);
      ctx.lineDashOffset = -time * t * 0.6;
      ctx.beginPath();
      ctx.ellipse(gx, gy + t * 0.03, t * 0.52, t * 0.52 * DEPTH * 0.7, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      ctx.globalAlpha = alpha;
    }

    // Standee (sprites are painted at the on-screen pixel size; t is already in device pixels).
    const left = X - w / 2;
    const top = Y - hgt - lift * t;
    const sprite = operatorSprite(op.def, t * OP_W);
    if (op.skillActive) {
      const blur = t * 0.2;
      ctx.drawImage(haloSprite(sprite, THEME.skillActive, blur), left - blur, top - blur, w + blur * 2, hgt + blur * 2);
    } else ctx.drawImage(sprite, left, top, w, hgt);
    const flash = fx.flashes.get(op.uid);
    if (flash) {
      ctx.globalAlpha = Math.min(1, flash * 4);
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(tintSprite(sprite, '#ff6b6b'), left, top, w, hgt);
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.globalAlpha = 1;
    const seen = this.remember(op.uid, sprite, op.px + px, op.py + py, z, OP_W, OP_H, op.hp / op.maxHp);
    seen.cx = gx;
    seen.top = lift > 0 ? NaN : top;
  }

  /** HP / SP bars on the foot of the standee, skill-ready badge and status icons above it. */
  private drawOperatorBars(b: Battle, op: OperatorUnit, time: number): void {
    const { ctx, view: v } = this;
    const seen = this.seen.get(op.uid);
    // Still dropping in: no bars yet.
    if (!seen || seen.top !== seen.top) return;
    const t = v.tile;
    const gx = seen.cx;
    const top = seen.top;
    const gy = v.sy(op.py, ELEVATION[b.grid.tile(op.x, op.y)]);
    const ratio = op.hp / op.maxHp;
    const bw = t * 0.76;
    const bx = gx - bw / 2;
    let by = gy + t * 0.1;
    const bh = Math.max(3, t * 0.06);
    this.bar(bx, by, bw, bh, ratio, ratio < 0.3 ? '#ff8a4d' : THEME.hpOperator, seen.lag, op.shields.length ? op.shieldTotal() / op.maxHp : 0);
    const skill = op.skill;
    if (skill) {
      by += bh + Math.max(1.5, t * 0.022);
      const sh = Math.max(2, t * 0.042);
      if (op.skillActive) this.bar(bx, by, bw, sh, op.skillRemaining / op.skillDuration, THEME.skillActive);
      else this.bar(bx, by, bw, sh, op.sp / skill.spCost, op.skillReady ? THEME.spReady : THEME.sp);
      if (op.skillReady && skill.trigger === 'manual' && !skill.strike) {
        // "Skill ready" badge on the card's shoulder, clear of units standing behind.
        const bs = t * 0.34;
        const blur = t * 0.13;
        const r = (bs / 2 + blur) * (1 + Math.sin(time * 5) * 0.06);
        ctx.drawImage(haloSprite(skillSprite(skill, bs), THEME.spReady, blur), gx + t * OP_W * 0.46 - r, top + t * 0.1 - r, r * 2, r * 2);
      }
    }
    this.drawStatuses(op, gx, top, t, time);
  }

  private drawStatuses(u: OperatorUnit | EnemyUnit, X: number, top: number, t: number, time: number): void {
    const { ctx } = this;
    if (u.statuses.size && u.hasStatus('stun')) {
      ctx.fillStyle = '#ffe27a';
      for (let i = 0; i < 3; i++) {
        const a = time * 4 + (i * Math.PI * 2) / 3;
        const x = X + Math.cos(a) * t * 0.22;
        const y = top - t * 0.08 + Math.sin(a) * t * 0.07;
        star(ctx, x, y, t * 0.06);
      }
    }
    const st = u.stats;
    const root = u.statuses.size > 0 && u.hasStatus('root');
    const silence = u.statuses.size > 0 && u.hasStatus('silence');
    const slow = u.side === 'enemy' && st.trend('speed') < 0;
    const fragile = st.trend('damageTaken') > 0;
    const buff = st.trend('atk') > 0 || st.trend('aspd') > 0;
    const count = +root + +silence + +slow + +fragile + +buff;
    if (!count) return;
    const ms = t * 0.2;
    let x = X - (count * ms) / 2;
    const y = top - ms * 1.15;
    const mark = (ref: string, color: string) => {
      const sp = iconSprite(ref, ms, color);
      if (sp) ctx.drawImage(sp, x, y, ms, ms);
      x += ms;
    };
    if (root) mark('gi:andromeda-chain', '#c9b28a');
    if (silence) mark('gi:silenced', '#b9a7ff');
    if (slow) mark('gi:snowflake-1', '#8fd3ff');
    if (fragile) mark('gi:cracked-shield', '#ff9a8a');
    if (buff) mark('gi:upgrade', '#ffd23f');
  }

  private drawEnemy(e: EnemyUnit, alpha: number, fx: Fx, time: number, selected: boolean, running: boolean): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    const pose = fx.pose(e.uid);
    const x = e.prevX + (e.x - e.prevX) * alpha + pose.dx;
    const y = e.prevY + (e.y - e.prevY) * alpha + pose.dy;
    const X = v.sx(x);
    const Y = v.sy(y);
    const size = enemySize(e, t);
    const w = size * pose.sx;
    const s = size * pose.sy;
    const moving = running && (e.x !== e.prevX || e.y !== e.prevY);
    // Walkers hop from foot to foot, flyers hover.
    const step = time * 7 * Math.min(2, Math.max(0.6, e.stats.get('speed'))) + e.uid;
    const lift = e.flying ? t * (0.42 + Math.sin(time * 3 + e.uid) * 0.04) : moving ? Math.abs(Math.sin(step)) * t * 0.045 : 0;
    const tilt = moving && !e.flying ? Math.sin(step) * 0.07 : 0;
    const boss = e.def.level === 'boss';
    this.shadow(X, Y, s * (e.flying ? 0.44 : 0.62), (e.flying ? 0.55 : 0.85) * pose.alpha);
    const top = Y - lift - s * 0.95;
    if (boss && !e.untargetable) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = (0.3 + 0.1 * Math.sin(time * 2)) * pose.alpha;
      ctx.drawImage(glowSprite('rgb(255,70,50)', size, 0), X - s, Y - s * 0.55, s * 2, s * 1.1);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }
    if (selected) {
      ctx.strokeStyle = '#ff6b6b';
      ctx.lineWidth = Math.max(2, t * 0.045);
      ctx.beginPath();
      ctx.ellipse(X, Y, s * 0.66, s * 0.66 * DEPTH * 0.6, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = pose.alpha;
    if (e.untargetable) {
      // Transforming into the next phase: translucent, pulsing, untouchable.
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.35 + 0.25 * Math.sin(time * 10);
      ctx.drawImage(glowSprite('rgb(255,194,58)', size, 0), X - s, top + s / 2 - s, s * 2, s * 2);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.45 + 0.2 * Math.sin(time * 10);
    }
    const sprite = enemySprite(e.def, size);
    const flash = fx.flashes.get(e.uid);
    const stunned = e.statuses.size > 0 && e.hasStatus('stun');
    const slow = e.stats.trend('speed') < 0;
    if (tilt) {
      ctx.save();
      ctx.translate(X, Y - lift);
      ctx.rotate(tilt);
      ctx.translate(-X, -(Y - lift));
    }
    ctx.drawImage(sprite, X - w / 2, top, w, s);
    if (flash || stunned || slow) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = flash ? Math.min(1, flash * 5) : 0.28;
      ctx.drawImage(tintSprite(sprite, flash ? '#ffffff' : stunned ? '#ffe27a' : '#5fb8ff'), X - w / 2, top, w, s);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (tilt) ctx.restore();
    ctx.globalAlpha = 1;
    if (e.shields.length) {
      const r = s * 0.66;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.2;
      ctx.drawImage(glowSprite('rgb(120,190,255)', size * 0.7, 0), X - r, top + s / 2 - r, r * 2, r * 2);
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = THEME.shield;
      ctx.globalAlpha = 0.6 + 0.2 * Math.sin(time * 4);
      ctx.lineWidth = Math.max(1.5, t * 0.03);
      ctx.beginPath();
      ctx.arc(X, top + s / 2, r * 0.95, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    const seen = this.remember(e.uid, sprite, x, y, lift / t, size / t, size / t, e.hp / e.maxHp);
    seen.cx = X;
    seen.top = top;
  }

  private drawEnemyBars(e: EnemyUnit, selected: boolean, time: number): void {
    const seen = this.seen.get(e.uid);
    if (!seen) return;
    const t = this.view.tile;
    const { cx: X, top } = seen;
    const s = seen.w * t;
    const boss = e.def.level === 'boss';
    const ratio = e.hp / e.maxHp;
    // Untouched rank-and-file show no bar: less clutter, and damage reads at a glance.
    let markY = top;
    if (ratio < 1 || selected || e.shields.length || e.def.level !== 'normal') {
      const bw = Math.max(t * 0.56, s * 0.9);
      const bh = Math.max(3, t * (boss ? 0.085 : e.def.level === 'elite' ? 0.07 : 0.055));
      markY = top - bh - t * 0.06;
      this.bar(X - bw / 2, markY, bw, bh, ratio, THEME.hpEnemy, seen.lag, e.shields.length ? e.shieldTotal() / e.maxHp : 0);
    }
    this.drawStatuses(e, X, markY, t, time);
  }

  private drawGhost(grid: Grid, g: NonNullable<Overlay['ghost']>, time: number): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    const z = ELEVATION[grid.tile(g.x, g.y)];
    const X = v.sx(g.x + 0.5);
    const Y = v.sy(g.y + 0.5, z);
    const s = t * OP_W;
    const sprite = operatorSprite(g.def, s);
    const hover = t * (0.1 + 0.03 * Math.sin(time * 4));
    const top = Y - t * OP_H - hover;
    this.shadow(X, Y + t * 0.05, t * 0.46, 0.8);
    ctx.globalAlpha = g.valid ? 0.92 : 0.45;
    ctx.drawImage(sprite, X - s / 2, top, s, t * OP_H);
    if (!g.valid) {
      ctx.globalAlpha = 0.45;
      ctx.drawImage(tintSprite(sprite, '#ff3b45'), X - s / 2, top, s, t * OP_H);
    }
    ctx.globalAlpha = 1;
    if (!g.dir) return;
    // Direction selector: ring with four arrows, the chosen one lit.
    ctx.save();
    ctx.translate(X, Y);
    ctx.scale(1, DEPTH);
    const R = t * 1.15;
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = Math.max(1.5, t * 0.035);
    ctx.setLineDash([t * 0.1, t * 0.08]);
    ctx.lineDashOffset = time * t * 0.3;
    ctx.beginPath();
    ctx.arc(0, 0, R, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const [d, [dx, dy]] of Object.entries(DIR_VEC) as [Direction, [number, number]][]) {
      ctx.save();
      ctx.translate(dx * R, dy * R);
      ctx.rotate(Math.atan2(dy, dx));
      const on = d === g.dir;
      ctx.fillStyle = on ? THEME.accent : 'rgba(255,255,255,0.5)';
      ctx.beginPath();
      const k = on ? 1.3 : 1;
      ctx.moveTo(t * 0.2 * k, 0);
      ctx.lineTo(-t * 0.1 * k, -t * 0.17 * k);
      ctx.lineTo(-t * 0.02, 0);
      ctx.lineTo(-t * 0.1 * k, t * 0.17 * k);
      ctx.fill();
      if (on) {
        ctx.strokeStyle = 'rgba(255,210,63,0.45)';
        ctx.lineWidth = t * 0.08;
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  private drawProjectiles(b: Battle, alpha: number): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    if (!b.projectiles.length) {
      if (this.trails.size) this.trails.clear();
      return;
    }
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const head = t * 0.16;
    for (const p of b.projectiles) {
      const x = p.prevX + (p.x - p.prevX) * alpha;
      const y = p.prevY + (p.y - p.prevY) * alpha;
      const z = this.projectileZ(b, p, x, y);
      const X = v.sx(x);
      const Y = v.sy(y, z);
      let trail = this.trails.get(p.id);
      if (!trail) this.trails.set(p.id, (trail = []));
      trail.push(X, Y);
      if (trail.length > 14) trail.splice(0, 2);
      const color = KIND_COLOR[p.kind];
      if (p.kind === 'physical' || p.kind === 'true') {
        const k = Math.max(0, trail.length - 6);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.5, t * 0.04);
        ctx.beginPath();
        ctx.moveTo(trail[k], trail[k + 1]);
        ctx.lineTo(X, Y);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(X - t * 0.03, Y - t * 0.03, t * 0.06, t * 0.06);
      } else {
        const dot = glowSprite(color, t * 0.07, 0);
        const m = trail.length / 2;
        for (let i = 0; i < m; i++) {
          const f = (i + 1) / m;
          ctx.globalAlpha = f * 0.5;
          const r = t * 0.07 * f;
          ctx.drawImage(dot, trail[i * 2] - r, trail[i * 2 + 1] - r, r * 2, r * 2);
        }
        ctx.globalAlpha = 1;
        ctx.drawImage(glowSprite(color, head), X - head, Y - head, head * 2, head * 2);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (this.trails.size > b.projectiles.length) {
      const live = new Set<number>();
      for (const p of b.projectiles) live.add(p.id);
      for (const id of this.trails.keys()) if (!live.has(id)) this.trails.delete(id);
    }
  }

  /** Projectiles fly at chest height, blending from shooter elevation to target elevation. */
  private projectileZ(b: Battle, p: Projectile, x: number, y: number): number {
    const z0 = p.from.side === 'operator' ? ELEVATION[b.grid.tile(p.from.x, p.from.y)] : 0;
    const z1 = p.target.side === 'operator' ? ELEVATION[b.grid.tile(p.target.x, p.target.y)] : p.target.flying ? 0.42 : 0;
    const tx = p.target.px - p.from.px;
    const ty = p.target.py - p.from.py;
    const total = Math.sqrt(tx * tx + ty * ty) || 1;
    const fx = x - p.from.px;
    const fy = y - p.from.py;
    const f = Math.min(1, Math.sqrt(fx * fx + fy * fy) / total);
    return z0 + (z1 - z0) * f + 0.4 + Math.sin(f * Math.PI) * 0.25;
  }
}

const byDepth = (a: DrawItem, b: DrawItem) => a.y - b.y;

/** On-screen token size of an enemy (canvas px). */
export function enemySize(e: EnemyUnit, tile: number): number {
  return Math.max(tile * 0.36, e.def.radius * 2 * tile * (e.def.level === 'boss' ? 1.2 : 1.3));
}

/** Vertical light curtain: opaque at the floor, fading upwards. */
const curtains = new Map<string, HTMLCanvasElement>();
function curtainSprite(rgb: string, tile: number): HTMLCanvasElement {
  const h = Math.max(4, Math.round(tile * 0.62));
  const key = `${rgb}|${h}`;
  let c = curtains.get(key);
  if (!c) {
    if (curtains.size > 24) curtains.clear();
    c = document.createElement('canvas');
    c.width = 4;
    c.height = h;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, rgb);
    g.fillStyle = grad;
    g.fillRect(0, 0, 4, h);
    curtains.set(key, c);
  }
  return c;
}

function star(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
    const rr = i % 2 ? r * 0.45 : r;
    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath();
  ctx.fill();
}
