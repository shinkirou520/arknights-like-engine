import type { BattleEvent } from '../core/events';
import { KIND_COLOR, THEME } from './theme';
import { DEPTH, type View } from './view';

type Particle =
  | { k: 'text'; x: number; y: number; z: number; text: string; color: string; size: number; age: number; life: number; rise: number }
  | { k: 'spark'; x: number; y: number; z: number; vx: number; vy: number; vz: number; color: string; age: number; life: number }
  | { k: 'slash'; x: number; y: number; z: number; angle: number; color: string; age: number; life: number }
  | { k: 'ring'; x: number; y: number; z: number; color: string; r0: number; r1: number; age: number; life: number; width: number }
  | { k: 'column'; x: number; y: number; z: number; color: string; age: number; life: number }
  | { k: 'bolt'; pts: { x: number; y: number }[]; z: number; color: string; age: number; life: number }
  | { k: 'streak'; x0: number; y0: number; x1: number; y1: number; z: number; color: string; age: number; life: number }
  | { k: 'tile'; x: number; y: number; color: string; age: number; life: number };

const rand = (a: number, b: number) => a + Math.random() * (b - a);

/**
 * Short-lived visual effects driven by battle events, in world coordinates.
 * Ages in (scaled) battle time so pausing freezes them.
 */
export class Fx {
  private items: Particle[] = [];
  /** uid → seconds of white hit-flash left. */
  readonly flashes = new Map<number, number>();
  shake = 0;
  leakFlash = 0;
  /** Latest boss spawn, for the warning banner. */
  bossWarning = 0;

  /**
   * @param zOf elevation (tiles) of the ground under a world point, so effects on highland sit on top.
   * @param isBoss whether a spawned enemy id is a boss.
   */
  consume(events: BattleEvent[], zOf: (x: number, y: number) => number, isBoss: (enemyId: string) => boolean): void {
    for (const e of events) {
      switch (e.type) {
        case 'damage': {
          const z = zOf(e.x, e.y) + 0.75;
          const color = KIND_COLOR[e.kind];
          this.flashes.set(e.uid, 0.12);
          if (e.amount <= 0) break;
          this.items.push({
            k: 'text',
            x: e.x + rand(-0.18, 0.18),
            y: e.y,
            z,
            text: e.crit ? `${Math.round(e.amount)}!` : String(Math.round(e.amount)),
            color,
            size: e.crit ? 1.35 : 1,
            age: 0,
            life: e.crit ? 1 : 0.8,
            rise: 0.55,
          });
          for (let i = 0; i < (e.crit ? 10 : 5); i++) {
            const a = rand(0, Math.PI * 2);
            const sp = rand(1.2, 3);
            this.items.push({ k: 'spark', x: e.x, y: e.y, z: z - 0.35, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.6, vz: rand(0.5, 2), color, age: 0, life: rand(0.18, 0.32) });
          }
          break;
        }
        case 'absorb':
          this.items.push({ k: 'text', x: e.x, y: e.y, z: zOf(e.x, e.y) + 0.95, text: `(${Math.round(e.amount)})`, color: THEME.shield, size: 0.8, age: 0, life: 0.7, rise: 0.4 });
          this.items.push({ k: 'ring', x: e.x, y: e.y, z: zOf(e.x, e.y) + 0.35, color: THEME.shield, r0: 0.3, r1: 0.45, age: 0, life: 0.25, width: 0.04 });
          break;
        case 'dodge':
          this.items.push({ k: 'text', x: e.x, y: e.y, z: zOf(e.x, e.y) + 0.85, text: 'MISS', color: '#c9d1da', size: 0.85, age: 0, life: 0.6, rise: 0.4 });
          break;
        case 'heal':
          this.items.push({ k: 'text', x: e.x, y: e.y, z: zOf(e.x, e.y) + 0.8, text: `+${Math.round(e.amount)}`, color: KIND_COLOR.heal, size: 0.95, age: 0, life: 0.8, rise: 0.5 });
          for (let i = 0; i < 4; i++) {
            this.items.push({ k: 'spark', x: e.x + rand(-0.25, 0.25), y: e.y, z: zOf(e.x, e.y) + 0.2, vx: 0, vy: 0, vz: rand(0.8, 1.6), color: KIND_COLOR.heal, age: 0, life: rand(0.4, 0.7) });
          }
          break;
        case 'attack':
          if (!e.projectile && e.kind !== 'heal') {
            this.items.push({
              k: 'slash',
              x: e.toX,
              y: e.toY,
              z: zOf(e.toX, e.toY) + 0.35,
              angle: Math.atan2(e.toY - e.fromY, e.toX - e.fromX) + rand(-0.5, 0.5),
              color: KIND_COLOR[e.kind],
              age: 0,
              life: 0.18,
            });
          }
          break;
        case 'chain': {
          const pts = [{ x: e.fromX, y: e.fromY }];
          for (let i = 1; i < 6; i++) {
            const f = i / 6;
            pts.push({ x: e.fromX + (e.toX - e.fromX) * f + rand(-0.12, 0.12), y: e.fromY + (e.toY - e.fromY) * f + rand(-0.12, 0.12) });
          }
          pts.push({ x: e.toX, y: e.toY });
          this.items.push({ k: 'bolt', pts, z: 0.4, color: KIND_COLOR[e.kind], age: 0, life: 0.22 });
          break;
        }
        case 'death': {
          const z = zOf(e.x, e.y) + 0.35;
          const color = e.side === 'enemy' ? '#ff6b6b' : '#9ad1ff';
          this.items.push({ k: 'ring', x: e.x, y: e.y, z: zOf(e.x, e.y), color, r0: 0.1, r1: 0.7, age: 0, life: 0.45, width: 0.06 });
          for (let i = 0; i < 12; i++) {
            const a = rand(0, Math.PI * 2);
            const sp = rand(0.8, 2.2);
            this.items.push({ k: 'spark', x: e.x, y: e.y, z, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.6, vz: rand(0.5, 2.5), color, age: 0, life: rand(0.3, 0.6) });
          }
          break;
        }
        case 'skillStart': {
          const z = zOf(e.x, e.y);
          this.items.push({ k: 'column', x: e.x, y: e.y, z, color: THEME.accent, age: 0, life: 0.55 });
          this.items.push({ k: 'ring', x: e.x, y: e.y, z, color: THEME.accent, r0: 0.2, r1: 1.2, age: 0, life: 0.5, width: 0.07 });
          this.items.push({ k: 'text', x: e.x, y: e.y, z: z + 1.3, text: e.skill, color: THEME.accent, size: 1.05, age: 0, life: 1.2, rise: 0.25 });
          break;
        }
        case 'deploy': {
          const x = e.x + 0.5;
          const y = e.y + 0.5;
          const z = zOf(x, y);
          this.items.push({ k: 'column', x, y, z, color: '#ffffff', age: 0, life: 0.35 });
          this.items.push({ k: 'ring', x, y, z, color: '#ffffff', r0: 0.1, r1: 0.9, age: 0, life: 0.35, width: 0.05 });
          break;
        }
        case 'status':
          this.items.push({
            k: 'text',
            x: e.x,
            y: e.y,
            z: zOf(e.x, e.y) + 1,
            text: { stun: '眩晕', root: '束缚', silence: '沉默' }[e.status],
            color: '#ffe27a',
            size: 0.8,
            age: 0,
            life: 0.8,
            rise: 0.3,
          });
          break;
        case 'shield':
          this.items.push({ k: 'ring', x: e.x, y: e.y, z: zOf(e.x, e.y) + 0.35, color: THEME.shield, r0: 0.6, r1: 0.42, age: 0, life: 0.35, width: 0.05 });
          break;
        case 'displace':
          this.items.push({ k: 'streak', x0: e.fromX, y0: e.fromY, x1: e.toX, y1: e.toY, z: 0.15, color: '#d8c7a0', age: 0, life: 0.4 });
          break;
        case 'cost':
          if (e.amount > 0) {
            this.items.push({ k: 'text', x: e.x, y: e.y, z: zOf(e.x, e.y) + 1.05, text: `+${e.amount} COST`, color: THEME.accent, size: 0.8, age: 0, life: 1, rise: 0.4 });
          }
          break;
        case 'leak':
          this.leakFlash = 0.7;
          this.shake = Math.max(this.shake, 0.35);
          this.items.push({ k: 'tile', x: Math.floor(e.x), y: Math.floor(e.y), color: '#ff4d57', age: 0, life: 0.6 });
          break;
        case 'phase': {
          this.shake = Math.max(this.shake, 0.5);
          this.items.push({ k: 'column', x: e.x, y: e.y, z: 0, color: '#ffc23a', age: 0, life: 1.2 });
          this.items.push({ k: 'ring', x: e.x, y: e.y, z: 0, color: '#ffc23a', r0: 0.2, r1: 2.2, age: 0, life: 0.9, width: 0.09 });
          this.items.push({ k: 'text', x: e.x, y: e.y, z: 1.6, text: e.name || `PHASE ${e.phase}`, color: '#ffc23a', size: 1.4, age: 0, life: 1.8, rise: 0.3 });
          break;
        }
        case 'spawn':
          if (isBoss(e.enemy)) this.bossWarning = 2.6;
          break;
      }
    }
  }

  update(dt: number): void {
    for (const p of this.items) {
      p.age += dt;
      if (p.k === 'spark') {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.vz -= 6 * dt;
      }
    }
    this.items = this.items.filter((p) => p.age < p.life);
    for (const [uid, t] of this.flashes) {
      if (t - dt <= 0) this.flashes.delete(uid);
      else this.flashes.set(uid, t - dt);
    }
    this.leakFlash = Math.max(0, this.leakFlash - dt);
    this.shake = Math.max(0, this.shake - dt);
    this.bossWarning = Math.max(0, this.bossWarning - dt);
  }

  clear(): void {
    this.items = [];
    this.flashes.clear();
    this.leakFlash = 0;
    this.shake = 0;
    this.bossWarning = 0;
  }

  draw(ctx: CanvasRenderingContext2D, v: View): void {
    const t = v.tile;
    for (const p of this.items) {
      const f = p.age / p.life;
      ctx.save();
      switch (p.k) {
        case 'text': {
          const ease = 1 - (1 - f) * (1 - f);
          ctx.globalAlpha = f < 0.7 ? 1 : 1 - (f - 0.7) / 0.3;
          const px = Math.round(t * 0.3 * p.size * (f < 0.12 ? 1 + (0.12 - f) * 3 : 1));
          ctx.font = `700 ${px}px 'Barlow Condensed', 'Noto Sans SC', sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const x = v.sx(p.x);
          const y = v.sy(p.y, p.z + ease * p.rise);
          ctx.lineWidth = Math.max(2, px * 0.16);
          ctx.strokeStyle = 'rgba(0,0,0,0.85)';
          ctx.strokeText(p.text, x, y);
          ctx.fillStyle = p.color;
          ctx.fillText(p.text, x, y);
          break;
        }
        case 'spark': {
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 1 - f;
          ctx.strokeStyle = p.color;
          ctx.lineWidth = Math.max(1, t * 0.03);
          const x = v.sx(p.x);
          const y = v.sy(p.y, p.z);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x - p.vx * t * 0.04, y - (p.vy * DEPTH - p.vz) * t * 0.04);
          ctx.stroke();
          break;
        }
        case 'slash': {
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 1 - f;
          ctx.translate(v.sx(p.x), v.sy(p.y, p.z));
          ctx.rotate(p.angle);
          ctx.strokeStyle = p.color;
          ctx.lineWidth = t * 0.07 * (1 - f * 0.6);
          ctx.lineCap = 'round';
          ctx.beginPath();
          const start = -1.1 + f * 0.9;
          ctx.arc(-t * 0.25, 0, t * 0.42, start, start + 1.2);
          ctx.stroke();
          break;
        }
        case 'ring': {
          ctx.globalAlpha = (1 - f) * 0.9;
          ctx.strokeStyle = p.color;
          ctx.lineWidth = t * p.width * (1 - f * 0.5);
          const r = (p.r0 + (p.r1 - p.r0) * (1 - (1 - f) * (1 - f))) * t;
          ctx.beginPath();
          ctx.ellipse(v.sx(p.x), v.sy(p.y, p.z), r, r * DEPTH, 0, 0, Math.PI * 2);
          ctx.stroke();
          break;
        }
        case 'column': {
          ctx.globalCompositeOperation = 'lighter';
          const x = v.sx(p.x);
          const y = v.sy(p.y, p.z);
          const w = t * 0.55 * (1 - f * 0.6);
          const hgt = t * 2.4;
          const g = ctx.createLinearGradient(0, y - hgt, 0, y);
          g.addColorStop(0, 'rgba(255,255,255,0)');
          g.addColorStop(1, p.color);
          ctx.globalAlpha = (1 - f) * 0.55;
          ctx.fillStyle = g;
          ctx.fillRect(x - w / 2, y - hgt, w, hgt);
          break;
        }
        case 'bolt': {
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = Math.random() < 0.25 ? 0.4 : 1 - f;
          ctx.strokeStyle = p.color;
          ctx.shadowColor = p.color;
          ctx.shadowBlur = t * 0.3;
          ctx.lineWidth = Math.max(1.5, t * 0.04);
          ctx.beginPath();
          p.pts.forEach((q, i) => (i ? ctx.lineTo(v.sx(q.x), v.sy(q.y, p.z)) : ctx.moveTo(v.sx(q.x), v.sy(q.y, p.z))));
          ctx.stroke();
          break;
        }
        case 'streak': {
          ctx.globalAlpha = (1 - f) * 0.7;
          ctx.strokeStyle = p.color;
          ctx.lineWidth = t * 0.12 * (1 - f);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(v.sx(p.x0), v.sy(p.y0, p.z));
          ctx.lineTo(v.sx(p.x1), v.sy(p.y1, p.z));
          ctx.stroke();
          break;
        }
        case 'tile':
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = (1 - f) * 0.7;
          ctx.fillStyle = p.color;
          ctx.fillRect(v.sx(p.x), v.sy(p.y), t, v.depth);
          break;
      }
      ctx.restore();
    }
  }
}

