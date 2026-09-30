import type { Battle } from '../core/battle';
import type { Cell, Grid } from '../core/grid';
import type { Waypoint } from '../core/pathfinding';
import { parseRange, rangeCells } from '../core/range';
import type { EnemyUnit, OperatorUnit, Projectile } from '../core/units';
import type { Direction, OperatorDef } from '../data/schema';
import type { Fx } from './fx';
import { enemySprite, iconSprite, operatorSprite, skillSprite } from './sprites';
import { paintTerrain } from './terrain';
import { KIND_COLOR, THEME } from './theme';
import { DEPTH, ELEVATION, View } from './view';

export interface Overlay {
  /** Tiles to tint green (valid deploy spots). */
  highlight?: Cell[];
  /** Operator being placed. `dir` null = still choosing a tile. */
  ghost?: { def: OperatorDef; x: number; y: number; dir: Direction | null; valid: boolean };
  selectedUid?: number;
  /** Bullet-time: dim the map so highlights and units stand out. */
  focus?: boolean;
  /** Route previews (editor). */
  paths?: { path: Waypoint[]; color: string; dashed?: boolean }[];
}

const DIR_VEC: Record<Direction, [number, number]> = { right: [1, 0], down: [0, 1], left: [-1, 0], up: [0, -1] };

export class Renderer {
  readonly ctx: CanvasRenderingContext2D;
  readonly view = new View();
  private terrain: HTMLCanvasElement | null = null;
  private terrainKey = '';
  private trails = new Map<number, { x: number; y: number }[]>();

  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  layout(grid: Grid, pad?: [number, number, number, number]): void {
    this.view.layout(this.canvas, grid.width, grid.height, pad);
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

  /** Map only (editor / previews). */
  drawMap(grid: Grid, rows: string[], time = 0): void {
    this.clear();
    this.drawTerrain(grid, rows);
    this.drawGates(grid, time);
  }

  clear(): void {
    const { ctx } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = THEME.background;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const g = ctx.createRadialGradient(this.canvas.width / 2, this.canvas.height * 0.45, 0, this.canvas.width / 2, this.canvas.height * 0.45, Math.max(this.canvas.width, this.canvas.height) * 0.7);
    g.addColorStop(0, 'rgba(60,66,76,0.35)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private drawTerrain(grid: Grid, rows: string[]): void {
    const v = this.view;
    const key = `${rows.join('|')}@${v.tile}:${v.ox},${v.oy}:${v.width}x${v.height}`;
    if (key !== this.terrainKey || !this.terrain) {
      this.terrain = paintTerrain(grid, v);
      this.terrainKey = key;
    }
    this.ctx.drawImage(this.terrain, 0, 0);
  }

  private drawGates(grid: Grid, time: number): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    for (let y = 0; y < grid.height; y++) {
      for (let x = 0; x < grid.width; x++) {
        const ch = grid.tile(x, y);
        if (ch !== 'S' && ch !== 'G') continue;
        const cx = v.sx(x + 0.5);
        const cy = v.sy(y + 0.5);
        const color = ch === 'S' ? THEME.spawnStroke : THEME.goalStroke;
        const pulse = 0.5 + 0.5 * Math.sin(time * 3 + x);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, t * 0.9);
        g.addColorStop(0, ch === 'S' ? `rgba(255,77,87,${0.35 + pulse * 0.2})` : `rgba(63,169,245,${0.35 + pulse * 0.2})`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(cx - t, cy - t, t * 2, t * 2);
        ctx.restore();
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(2, t * 0.06);
        const m = t * 0.14;
        ctx.strokeRect(v.sx(x) + m, v.sy(y) + m * DEPTH, t - 2 * m, v.depth - 2 * m * DEPTH);
        // Inner glyph: chevrons for spawns, a rotating diamond for the goal.
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(1, DEPTH);
        ctx.fillStyle = color;
        if (ch === 'S') {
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
  }

  /** Tint tile top faces (at their elevation). */
  highlightCells(grid: Grid, cells: Cell[], fill: string, stroke: string, pulse = 0): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    ctx.save();
    for (const c of cells) {
      if (!grid.inBounds(c.x, c.y)) continue;
      const z = ELEVATION[grid.tile(c.x, c.y)];
      const x0 = v.sx(c.x);
      const y0 = v.sy(c.y, z);
      ctx.globalAlpha = 0.75 + pulse * 0.25;
      ctx.fillStyle = fill;
      ctx.fillRect(x0 + 1, y0 + 1, t - 2, v.depth - 2);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Math.max(1, t * 0.035);
      ctx.strokeRect(x0 + t * 0.06, y0 + t * 0.05, t - t * 0.12, v.depth - t * 0.1);
    }
    ctx.restore();
  }

  drawPath(path: Waypoint[], color: string, dashed = true): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    if (path.length < 2) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, t * 0.06);
    ctx.lineJoin = 'round';
    if (dashed) ctx.setLineDash([t * 0.18, t * 0.12]);
    ctx.beginPath();
    path.forEach((w, i) => (i ? ctx.lineTo(v.sx(w.x), v.sy(w.y)) : ctx.moveTo(v.sx(w.x), v.sy(w.y))));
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
    const { ctx, view: v } = this;
    this.clear();
    ctx.save();
    if (fx.shake > 0) ctx.translate((Math.random() - 0.5) * v.tile * 0.12 * fx.shake, (Math.random() - 0.5) * v.tile * 0.12 * fx.shake);
    this.drawTerrain(b.grid, b.level.tiles);
    this.drawGates(b.grid, time);

    if (overlay.focus) {
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.fillRect(-20, -20, this.canvas.width + 40, this.canvas.height + 40);
    }
    const pulse = 0.5 + 0.5 * Math.sin(time * 5);
    if (overlay.highlight) this.highlightCells(b.grid, overlay.highlight, THEME.deployable, THEME.deployableStroke, pulse);
    const selected = overlay.selectedUid !== undefined ? b.operators.find((o) => o.uid === overlay.selectedUid) : undefined;
    if (selected) this.highlightCells(b.grid, selected.cells, THEME.range, THEME.rangeStroke);
    const ghostDir = overlay.ghost?.dir;
    if (overlay.ghost && ghostDir) {
      const g = overlay.ghost;
      this.highlightCells(b.grid, rangeCells(parseRange(g.def.range), { x: g.x, y: g.y }, ghostDir), THEME.range, THEME.rangeStroke);
    }
    for (const p of overlay.paths ?? []) this.drawPath(p.path, p.color, p.dashed);

    // Painter's order: further back (smaller y) first; flyers after ground units in the same row.
    const drawables: { y: number; draw: () => void }[] = [];
    for (const op of b.operators) drawables.push({ y: op.y + 0.5, draw: () => this.drawOperator(b, op, op.uid === overlay.selectedUid, fx, time) });
    for (const e of b.enemies) {
      const y = e.prevY + (e.y - e.prevY) * alpha;
      drawables.push({ y: y + (e.flying ? 0.05 : 0), draw: () => this.drawEnemy(e, alpha, fx, time) });
    }
    drawables.sort((a, c) => a.y - c.y);
    for (const d of drawables) d.draw();

    if (overlay.ghost) this.drawGhost(b.grid, overlay.ghost, time);
    this.drawProjectiles(b, alpha);
    fx.draw(ctx, v);
    ctx.restore();

    if (fx.leakFlash > 0) {
      const g = ctx.createRadialGradient(this.canvas.width / 2, this.canvas.height / 2, Math.min(this.canvas.width, this.canvas.height) * 0.3, this.canvas.width / 2, this.canvas.height / 2, Math.max(this.canvas.width, this.canvas.height) * 0.7);
      g.addColorStop(0, 'rgba(234,74,80,0)');
      g.addColorStop(1, `rgba(234,74,80,${fx.leakFlash * 0.6})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  private bar(x: number, y: number, w: number, h: number, ratio: number, color: string, extra = 0, extraColor = THEME.shield): void {
    const { ctx } = this;
    ctx.fillStyle = THEME.barBack;
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    const r = Math.max(0, Math.min(1, ratio));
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
    ctx.fillStyle = `rgba(0,0,0,${alpha})`;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * DEPTH * 0.55, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawOperator(b: Battle, op: OperatorUnit, selected: boolean, fx: Fx, time: number): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    const z = ELEVATION[b.grid.tile(op.x, op.y)];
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

    // Token.
    const top = Y - s * 1.02;
    if (op.skillActive) {
      ctx.save();
      ctx.shadowColor = THEME.skillActive;
      ctx.shadowBlur = t * 0.35;
      ctx.drawImage(operatorSprite(op.def, s * v.dpr) as CanvasImageSource, X - s / 2, top, s, s);
      ctx.restore();
    } else ctx.drawImage(operatorSprite(op.def, s * v.dpr), X - s / 2, top, s, s);
    const flash = fx.flashes.get(op.uid);
    if (flash) {
      ctx.save();
      ctx.globalAlpha = flash * 3;
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = '#ff6b6b';
      ctx.fillRect(X - s / 2, top, s, s);
      ctx.restore();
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
    this.bar(bx, by, bw, Math.max(3, t * 0.065), op.hp / op.maxHp, THEME.hpOperator, op.shieldTotal() / op.maxHp);
    const skill = op.skill;
    if (skill) {
      by += Math.max(4, t * 0.08);
      if (op.skillActive) this.bar(bx, by, bw, Math.max(2, t * 0.045), op.skillRemaining / op.skillDuration, THEME.skillActive);
      else this.bar(bx, by, bw, Math.max(2, t * 0.045), op.sp / skill.spCost, op.skillReady ? THEME.spReady : THEME.sp);
      if (op.skillReady && skill.trigger === 'manual' && !skill.strike) {
        const bs = t * 0.42;
        const bob = Math.sin(time * 5) * t * 0.04;
        ctx.save();
        ctx.shadowColor = THEME.spReady;
        ctx.shadowBlur = t * 0.3;
        ctx.drawImage(skillSprite(skill, bs * v.dpr), X + s * 0.18, top - bs * 0.55 + bob, bs, bs);
        ctx.restore();
      }
    }
    this.drawStatuses(op, X, top, t, time);
  }

  private drawStatuses(u: OperatorUnit | EnemyUnit, X: number, top: number, t: number, time: number): void {
    const { ctx } = this;
    if (u.hasStatus('stun')) {
      ctx.save();
      ctx.fillStyle = '#ffe27a';
      for (let i = 0; i < 3; i++) {
        const a = time * 4 + (i * Math.PI * 2) / 3;
        const x = X + Math.cos(a) * t * 0.22;
        const y = top - t * 0.08 + Math.sin(a) * t * 0.07;
        star(ctx, x, y, t * 0.06);
      }
      ctx.restore();
    }
    const marks: [string, string][] = [];
    if (u.hasStatus('root')) marks.push(['gi:andromeda-chain', '#c9b28a']);
    if (u.hasStatus('silence')) marks.push(['gi:silenced', '#b9a7ff']);
    if (u.side === 'enemy' && u.stats.trend('speed') < 0) marks.push(['gi:snowflake-1', '#8fd3ff']);
    if (u.stats.trend('damageTaken') > 0) marks.push(['gi:cracked-shield', '#ff9a8a']);
    if (u.stats.trend('atk') > 0 || u.stats.trend('aspd') > 0) marks.push(['gi:upgrade', '#ffd23f']);
    const ms = t * 0.2;
    marks.forEach(([ref, color], i) => {
      const sp = iconSprite(ref, ms * this.view.dpr, color);
      if (sp) ctx.drawImage(sp, X - (marks.length * ms) / 2 + i * ms, top - ms * 1.15, ms, ms);
    });
  }

  private drawEnemy(e: EnemyUnit, alpha: number, fx: Fx, time: number): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    const x = e.prevX + (e.x - e.prevX) * alpha;
    const y = e.prevY + (e.y - e.prevY) * alpha;
    const X = v.sx(x);
    const Y = v.sy(y);
    const boss = e.def.level === 'boss';
    const s = Math.max(t * 0.36, e.def.radius * 2 * t * (boss ? 1.2 : 1.3));
    const lift = e.flying ? t * (0.42 + Math.sin(time * 3 + e.uid) * 0.04) : 0;
    this.shadow(X, Y, s * (e.flying ? 0.35 : 0.5), e.flying ? 0.35 : 0.5);
    const top = Y - lift - s * 0.95;
    if (e.untargetable) {
      // Transforming into the next phase: translucent, pulsing, untouchable.
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(X, top + s / 2, 0, X, top + s / 2, s);
      g.addColorStop(0, `rgba(255,194,58,${0.35 + 0.25 * Math.sin(time * 10)})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(X - s, top - s / 2, s * 2, s * 2);
      ctx.restore();
      ctx.globalAlpha = 0.45 + 0.2 * Math.sin(time * 10);
    }
    ctx.drawImage(enemySprite(e.def, s * v.dpr), X - s / 2, top, s, s);
    ctx.globalAlpha = 1;
    const stunned = e.hasStatus('stun');
    const flash = fx.flashes.get(e.uid);
    if (flash || stunned || e.stats.trend('speed') < 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(X, top + s / 2, s / 2, 0, Math.PI * 2);
      ctx.clip();
      ctx.globalCompositeOperation = 'lighter';
      if (flash) {
        ctx.globalAlpha = flash * 4;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(X - s / 2, top, s, s);
      } else {
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = stunned ? '#ffe27a' : '#5fb8ff';
        ctx.fillRect(X - s / 2, top, s, s);
      }
      ctx.restore();
    }
    if (e.shields.length) {
      ctx.save();
      ctx.strokeStyle = THEME.shield;
      ctx.globalAlpha = 0.55 + 0.2 * Math.sin(time * 4);
      ctx.lineWidth = Math.max(1.5, t * 0.04);
      ctx.beginPath();
      ctx.arc(X, top + s / 2, s * 0.62, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    const bw = Math.max(t * 0.6, s * 0.95);
    const bh = Math.max(3, t * (boss ? 0.09 : e.def.level === 'elite' ? 0.075 : 0.06));
    this.bar(X - bw / 2, top - bh - t * 0.06, bw, bh, e.hp / e.maxHp, THEME.hpEnemy, e.shieldTotal() / e.maxHp);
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
    ctx.drawImage(operatorSprite(g.def, s * v.dpr), X - s / 2, Y - s * 1.02, s, s);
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
      if (on) {
        ctx.shadowColor = THEME.accent;
        ctx.shadowBlur = t * 0.3;
      }
      ctx.beginPath();
      const k = on ? 1.3 : 1;
      ctx.moveTo(t * 0.2 * k, 0);
      ctx.lineTo(-t * 0.1 * k, -t * 0.17 * k);
      ctx.lineTo(-t * 0.02, 0);
      ctx.lineTo(-t * 0.1 * k, t * 0.17 * k);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  private drawProjectiles(b: Battle, alpha: number): void {
    const { ctx, view: v } = this;
    const t = v.tile;
    const live = new Set<number>();
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const p of b.projectiles) {
      live.add(p.id);
      const x = p.prevX + (p.x - p.prevX) * alpha;
      const y = p.prevY + (p.y - p.prevY) * alpha;
      const z = this.projectileZ(b, p, x, y);
      const X = v.sx(x);
      const Y = v.sy(y, z);
      const trail = this.trails.get(p.id) ?? [];
      trail.push({ x: X, y: Y });
      if (trail.length > 7) trail.shift();
      this.trails.set(p.id, trail);
      const color = KIND_COLOR[p.kind];
      if (p.kind === 'physical' || p.kind === 'true') {
        const tail = trail[Math.max(0, trail.length - 3)];
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.5, t * 0.04);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tail.x, tail.y);
        ctx.lineTo(X, Y);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(X, Y, Math.max(1.5, t * 0.035), 0, Math.PI * 2);
        ctx.fill();
      } else {
        for (let i = 0; i < trail.length; i++) {
          const q = trail[i];
          ctx.globalAlpha = ((i + 1) / trail.length) * 0.35;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(q.x, q.y, t * 0.05 * ((i + 1) / trail.length), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        const g = ctx.createRadialGradient(X, Y, 0, X, Y, t * 0.16);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.35, color);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(X, Y, t * 0.16, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
    for (const id of this.trails.keys()) if (!live.has(id)) this.trails.delete(id);
  }

  /** Projectiles fly at chest height, blending from shooter elevation to target elevation. */
  private projectileZ(b: Battle, p: Projectile, x: number, y: number): number {
    const z0 = p.from.side === 'operator' ? ELEVATION[b.grid.tile(p.from.x, p.from.y)] : 0;
    const z1 = p.target.side === 'operator' ? ELEVATION[b.grid.tile(p.target.x, p.target.y)] : p.target.flying ? 0.42 : 0;
    const total = Math.hypot(p.target.px - p.from.px, p.target.py - p.from.py) || 1;
    const f = Math.min(1, Math.hypot(x - p.from.px, y - p.from.py) / total);
    return z0 + (z1 - z0) * f + 0.4 + Math.sin(f * Math.PI) * 0.25;
  }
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
