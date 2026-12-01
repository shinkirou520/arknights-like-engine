import type { Battle } from '../core/battle';
import type { Cell, Grid } from '../core/grid';
import type { Waypoint } from '../core/pathfinding';
import { parseRange, rangeCells } from '../core/range';
import type { EnemyUnit, OperatorUnit, Projectile } from '../core/units';
import type { Direction, OperatorDef, TileChar } from '../data/schema';
import type { Fx } from './fx';
import { enemySprite, glowSprite, haloSprite, iconSprite, operatorSprite, skillSprite, tintSprite } from './sprites';
import { paintTerrain } from './terrain';
import { KIND_COLOR, THEME } from './theme';
import { DEPTH, ELEVATION, View } from './view';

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

  constructor(readonly canvas: HTMLCanvasElement) {
    // Opaque: every frame paints the whole canvas, and the compositor can skip blending it.
    this.ctx = canvas.getContext('2d', { alpha: false })!;
  }

  /** Fit the map to the canvas' current CSS size (reads layout; fine for one-off previews). */
  layout(grid: Grid, pad?: [number, number, number, number]): void {
    this.view.layout(this.canvas, grid.width, grid.height, pad);
  }

  /** Fit the map to a known CSS size (from a ResizeObserver), without forcing layout. */
  layoutTo(grid: Grid, cssW: number, cssH: number, pad?: [number, number, number, number]): void {
    this.view.layoutSize(this.canvas, cssW, cssH, grid.width, grid.height, pad, this.maxDpr);
  }

  cellAt(cssX: number, cssY: number, grid: Grid): Cell | null {
    return this.view.cellAt(cssX, cssY, grid);
  }

  /** Elevation of the tile under a world point. */
  zAt(grid: Grid, x: number, y: number): number {
    return ELEVATION[grid.tile(Math.floor(x), Math.floor(y))];
  }

  /** CSS-pixel position of an operator's token centre (for DOM overlays). */
  operatorScreen(grid: Grid, op: { x: number; y: number }): { x: number; y: number; size: number } {
    const v = this.view;
    const z = ELEVATION[grid.tile(op.x, op.y)];
    const s = v.tile * 0.74;
    return { x: v.css(v.sx(op.x + 0.5)), y: v.css(v.sy(op.y + 0.5, z) - s * 0.5), size: v.css(s) };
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

  clear(): void {
    const { ctx, canvas } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    paintBackground(ctx, canvas.width, canvas.height);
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
      paintBackground(g, c.width, c.height);
      g.drawImage(paintTerrain(grid, v), 0, 0);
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

  private drawGates(grid: Grid, time: number): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    for (const { x, y, spawn } of this.gateList(grid)) {
      const cx = v.sx(x + 0.5);
      const cy = v.sy(y + 0.5);
      const color = spawn ? THEME.spawnStroke : THEME.goalStroke;
      const pulse = 0.5 + 0.5 * Math.sin(time * 3 + x);
      const glow = glowSprite(spawn ? 'rgb(255,77,87)' : 'rgb(63,169,245)', t * 0.9, 0);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.35 + pulse * 0.2;
      ctx.drawImage(glow, cx - t * 0.9, cy - t * 0.9, t * 1.8, t * 1.8);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, t * 0.06);
      const m = t * 0.14;
      ctx.strokeRect(v.sx(x) + m, v.sy(y) + m * DEPTH, t - 2 * m, v.depth - 2 * m * DEPTH);
      // Inner glyph: chevrons for spawns, a rotating diamond for the goal.
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, DEPTH);
      ctx.fillStyle = color;
      if (spawn) {
        const off = ((time * 0.8) % 1) * t * 0.2;
        for (let i = -1; i <= 1; i++) {
          ctx.globalAlpha = 0.35 + 0.3 * (i + 1);
          ctx.beginPath();
          const bx = i * t * 0.14 + off - t * 0.1;
          ctx.moveTo(bx, -t * 0.14);
          ctx.lineTo(bx + t * 0.1, 0);
          ctx.lineTo(bx, t * 0.14);
          ctx.lineTo(bx + t * 0.04, 0);
          ctx.fill();
        }
      } else {
        ctx.rotate(time * 0.8);
        ctx.globalAlpha = 0.9;
        ctx.beginPath();
        const r = t * (0.16 + pulse * 0.03);
        ctx.moveTo(0, -r);
        ctx.lineTo(r, 0);
        ctx.lineTo(0, r);
        ctx.lineTo(-r, 0);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  /** Tint tile top faces (at their elevation). */
  highlightCells(grid: Grid, cells: Cell[], fill: string, stroke: string, pulse = 0): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    ctx.save();
    ctx.globalAlpha = 0.75 + pulse * 0.25;
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(1, t * 0.035);
    for (const c of cells) {
      if (!grid.inBounds(c.x, c.y)) continue;
      const z = ELEVATION[grid.tile(c.x, c.y)];
      const x0 = v.sx(c.x);
      const y0 = v.sy(c.y, z);
      ctx.fillRect(x0 + 1, y0 + 1, t - 2, v.depth - 2);
      ctx.strokeRect(x0 + t * 0.06, y0 + t * 0.05, t - t * 0.12, v.depth - t * 0.1);
    }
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

  /** One full battle frame. `alpha` interpolates moving things between ticks; `time` drives animation. */
  render(b: Battle, alpha: number, overlay: Overlay, fx: Fx, time: number): void {
    const { ctx, view: v, canvas } = this;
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
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.fillRect(-20, -20, canvas.width + 40, canvas.height + 40);
    }
    const pulse = 0.5 + 0.5 * Math.sin(time * 5);
    if (overlay.highlight) this.highlightCells(b.grid, overlay.highlight, THEME.deployable, THEME.deployableStroke, pulse);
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
      else if (it.en) this.drawEnemy(it.en, alpha, fx, time, it.en.uid === overlay.selectedEnemyUid);
    }

    if (g) this.drawGhost(b.grid, g, time);
    this.drawProjectiles(b, alpha);
    fx.draw(ctx, v);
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

  private bar(x: number, y: number, w: number, h: number, ratio: number, color: string, extra = 0, extraColor = THEME.shield): void {
    const { ctx } = this;
    ctx.fillStyle = THEME.barBack;
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    const r = ratio > 1 ? 1 : ratio < 0 ? 0 : ratio;
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w * r, h);
    if (extra > 0) {
      ctx.fillStyle = extraColor;
      ctx.fillRect(x + w * r, y, w * Math.min(1 - r, extra), h);
      if (r + extra > 1) {
        ctx.globalAlpha = 0.8;
        ctx.fillRect(x, y, w * Math.min(1, r + extra - 1), h * 0.4);
        ctx.globalAlpha = 1;
      }
    }
  }

  private shadow(x: number, y: number, r: number, alpha = 0.5): void {
    const { ctx } = this;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * DEPTH * 0.55, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  private drawOperator(b: Battle, op: OperatorUnit, selected: boolean, fx: Fx, time: number): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    const z = ELEVATION[b.grid.tile(op.x, op.y) as TileChar];
    const X = v.sx(op.px);
    const Y = v.sy(op.py, z);
    const s = t * 0.74;

    // Ground: shadow, facing chevron, skill aura.
    this.shadow(X, Y + t * 0.04, t * 0.42);
    const [dx, dy] = DIR_VEC[op.dir];
    ctx.save();
    ctx.translate(X + dx * t * 0.45, Y + dy * v.depth * 0.45);
    ctx.scale(1, DEPTH);
    ctx.rotate(Math.atan2(dy, dx));
    ctx.fillStyle = selected ? THEME.accent : 'rgba(255,255,255,0.8)';
    ctx.beginPath();
    ctx.moveTo(t * 0.1, 0);
    ctx.lineTo(-t * 0.06, -t * 0.11);
    ctx.lineTo(-t * 0.06, t * 0.11);
    ctx.fill();
    ctx.restore();
    if (op.skillActive) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = THEME.skillActive;
      ctx.lineWidth = t * 0.05;
      ctx.setLineDash([t * 0.18, t * 0.1]);
      ctx.lineDashOffset = -time * t * 0.6;
      ctx.beginPath();
      ctx.ellipse(X, Y, t * 0.5, t * 0.5 * DEPTH, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Token (sprites are painted at the on-screen pixel size; t is already in device pixels).
    const top = Y - s * 1.02;
    const sprite = operatorSprite(op.def, s);
    if (op.skillActive) {
      const blur = t * 0.2;
      ctx.drawImage(haloSprite(sprite, THEME.skillActive, blur), X - s / 2 - blur, top - blur, s + blur * 2, s + blur * 2);
    } else ctx.drawImage(sprite, X - s / 2, top, s, s);
    const flash = fx.flashes.get(op.uid);
    if (flash) {
      ctx.globalAlpha = Math.min(1, flash * 3);
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(tintSprite(sprite, '#ff6b6b'), X - s / 2, top, s, s);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }
    if (selected) {
      ctx.strokeStyle = THEME.accent;
      ctx.lineWidth = Math.max(2, t * 0.05);
      ctx.strokeRect(X - s / 2 - 3, top - 3, s + 6, s + 6);
    }

    // Bars under the token.
    const bw = t * 0.78;
    const bx = X - bw / 2;
    let by = Y - s * 0.02 + t * 0.06;
    this.bar(bx, by, bw, Math.max(3, t * 0.065), op.hp / op.maxHp, THEME.hpOperator, op.shields.length ? op.shieldTotal() / op.maxHp : 0);
    const skill = op.skill;
    if (skill) {
      by += Math.max(4, t * 0.08);
      if (op.skillActive) this.bar(bx, by, bw, Math.max(2, t * 0.045), op.skillRemaining / op.skillDuration, THEME.skillActive);
      else this.bar(bx, by, bw, Math.max(2, t * 0.045), op.sp / skill.spCost, op.skillReady ? THEME.spReady : THEME.sp);
      if (op.skillReady && skill.trigger === 'manual' && !skill.strike) {
        const bs = t * 0.42;
        const bob = Math.sin(time * 5) * t * 0.04;
        const blur = t * 0.15;
        ctx.drawImage(haloSprite(skillSprite(skill, bs), THEME.spReady, blur), X + s * 0.18 - blur, top - bs * 0.55 + bob - blur, bs + blur * 2, bs + blur * 2);
      }
    }
    this.drawStatuses(op, X, top, t, time);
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

  private drawEnemy(e: EnemyUnit, alpha: number, fx: Fx, time: number, selected: boolean): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    const x = e.prevX + (e.x - e.prevX) * alpha;
    const y = e.prevY + (e.y - e.prevY) * alpha;
    const X = v.sx(x);
    const Y = v.sy(y);
    const s = enemySize(e, t);
    const lift = e.flying ? t * (0.42 + Math.sin(time * 3 + e.uid) * 0.04) : 0;
    this.shadow(X, Y, s * (e.flying ? 0.35 : 0.5), e.flying ? 0.35 : 0.5);
    const top = Y - lift - s * 0.95;
    if (selected) {
      ctx.strokeStyle = '#ff6b6b';
      ctx.lineWidth = Math.max(2, t * 0.045);
      ctx.beginPath();
      ctx.ellipse(X, Y, s * 0.62, s * 0.62 * DEPTH * 0.6, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (e.untargetable) {
      // Transforming into the next phase: translucent, pulsing, untouchable.
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.35 + 0.25 * Math.sin(time * 10);
      ctx.drawImage(glowSprite('rgb(255,194,58)', s, 0), X - s, top + s / 2 - s, s * 2, s * 2);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.45 + 0.2 * Math.sin(time * 10);
    }
    const sprite = enemySprite(e.def, s);
    ctx.drawImage(sprite, X - s / 2, top, s, s);
    ctx.globalAlpha = 1;
    const flash = fx.flashes.get(e.uid);
    const stunned = e.statuses.size > 0 && e.hasStatus('stun');
    if (flash || stunned || e.stats.trend('speed') < 0) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = flash ? Math.min(1, flash * 4) : 0.25;
      ctx.drawImage(tintSprite(sprite, flash ? '#ffffff' : stunned ? '#ffe27a' : '#5fb8ff'), X - s / 2, top, s, s);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }
    if (e.shields.length) {
      ctx.strokeStyle = THEME.shield;
      ctx.globalAlpha = 0.55 + 0.2 * Math.sin(time * 4);
      ctx.lineWidth = Math.max(1.5, t * 0.04);
      ctx.beginPath();
      ctx.arc(X, top + s / 2, s * 0.62, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    const bw = Math.max(t * 0.6, s * 0.95);
    const bh = Math.max(3, t * (e.def.level === 'boss' ? 0.09 : e.def.level === 'elite' ? 0.075 : 0.06));
    this.bar(X - bw / 2, top - bh - t * 0.06, bw, bh, e.hp / e.maxHp, THEME.hpEnemy, e.shields.length ? e.shieldTotal() / e.maxHp : 0);
    this.drawStatuses(e, X, top - bh - t * 0.06, t, time);
  }

  private drawGhost(grid: Grid, g: NonNullable<Overlay['ghost']>, time: number): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    const z = ELEVATION[grid.tile(g.x, g.y)];
    const X = v.sx(g.x + 0.5);
    const Y = v.sy(g.y + 0.5, z);
    const s = t * 0.74;
    ctx.save();
    ctx.globalAlpha = g.valid ? 0.85 : 0.35;
    ctx.drawImage(operatorSprite(g.def, s), X - s / 2, Y - s * 1.02, s, s);
    ctx.restore();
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

function paintBackground(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = THEME.background;
  ctx.fillRect(0, 0, w, h);
  const g = ctx.createRadialGradient(w / 2, h * 0.45, 0, w / 2, h * 0.45, Math.max(w, h) * 0.7);
  g.addColorStop(0, 'rgba(60,66,76,0.35)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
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
