import type { Grid } from '../core/grid';
import type { TileChar } from '../data/schema';
import { DEPTH, ELEVATION, type View } from './view';

interface TileStyle {
  top: [string, string];
  front?: [string, string];
  edge?: string;
  inset?: string;
}

const STYLE: Record<TileChar, TileStyle> = {
  '.': { top: ['#454b54', '#393e46'], edge: 'rgba(255,255,255,0.10)', inset: 'rgba(255,255,255,0.07)' },
  '=': { top: ['#2c2f34', '#26292d'], edge: 'rgba(255,255,255,0.04)' },
  S: { top: ['#3a2527', '#2e1d1f'], edge: 'rgba(255,90,90,0.25)' },
  G: { top: ['#1f2b3d', '#1a2433'], edge: 'rgba(90,160,255,0.25)' },
  '^': { top: ['#6b7683', '#56606c'], front: ['#353c45', '#262b31'], edge: 'rgba(255,255,255,0.35)', inset: 'rgba(255,255,255,0.10)' },
  '#': { top: ['#24272c', '#1d2024'], front: ['#15171a', '#101113'], edge: 'rgba(255,255,255,0.06)' },
};

/** Paint the static map (tiles, block faces, contact shadows) once into an offscreen canvas. */
export function paintTerrain(grid: Grid, view: View): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = view.width;
  c.height = view.height;
  const ctx = c.getContext('2d')!;
  const t = view.tile;
  const d = view.depth;

  // Ground shadow under the whole map.
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(view.sx(0) - 6, view.sy(0) - 6, grid.width * t + 12, grid.height * d + 16);

  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const ch = grid.tile(x, y);
      const s = STYLE[ch];
      const z = ELEVATION[ch];
      const x0 = view.sx(x);
      const top = view.sy(y, z);
      const hz = z * t;

      // Top face.
      const g = ctx.createLinearGradient(0, top, 0, top + d);
      g.addColorStop(0, s.top[0]);
      g.addColorStop(1, s.top[1]);
      ctx.fillStyle = g;
      ctx.fillRect(x0, top, t, d);

      // Contact shadow from a taller block directly behind (north).
      const behind = y > 0 ? ELEVATION[grid.tile(x, y - 1)] : 0;
      if (behind > z) {
        const sh = ctx.createLinearGradient(0, top, 0, top + d * 0.45);
        sh.addColorStop(0, 'rgba(0,0,0,0.45)');
        sh.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = sh;
        ctx.fillRect(x0, top, t, d * 0.45);
      }
      // Side shadows from taller neighbours.
      for (const [nx, side] of [
        [x - 1, 0],
        [x + 1, 1],
      ] as const) {
        const nz = nx >= 0 && nx < grid.width ? ELEVATION[grid.tile(nx, y)] : 0;
        if (nz > z) {
          const sg = ctx.createLinearGradient(side ? x0 + t : x0, 0, side ? x0 + t * 0.8 : x0 + t * 0.2, 0);
          sg.addColorStop(0, 'rgba(0,0,0,0.3)');
          sg.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = sg;
          ctx.fillRect(side ? x0 + t * 0.8 : x0, top, t * 0.2, d);
        }
      }

      if (s.inset) {
        const m = t * 0.1;
        ctx.strokeStyle = s.inset;
        ctx.lineWidth = Math.max(1, t * 0.02);
        ctx.strokeRect(x0 + m, top + m * DEPTH, t - 2 * m, d - 2 * m * DEPTH);
      }
      if (ch === '=') {
        // Faint lane hatching on non-deployable road.
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, top, t, d);
        ctx.clip();
        ctx.strokeStyle = 'rgba(255,255,255,0.035)';
        ctx.lineWidth = Math.max(1, t * 0.04);
        for (let k = -t; k < t * 2; k += t * 0.22) {
          ctx.beginPath();
          ctx.moveTo(x0 + k, top + d);
          ctx.lineTo(x0 + k + d, top);
          ctx.stroke();
        }
        ctx.restore();
      }
      if (s.edge) {
        ctx.fillStyle = s.edge;
        ctx.fillRect(x0, top, t, Math.max(1, t * 0.025));
      }

      // Front face of raised blocks.
      if (s.front && hz > 0) {
        const fg = ctx.createLinearGradient(0, top + d, 0, top + d + hz);
        fg.addColorStop(0, s.front[0]);
        fg.addColorStop(1, s.front[1]);
        ctx.fillStyle = fg;
        ctx.fillRect(x0, top + d, t, hz);
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.fillRect(x0, top + d, t, Math.max(1, t * 0.015));
      }
      // Subtle grid seam.
      if (ch !== '#') {
        ctx.strokeStyle = 'rgba(0,0,0,0.35)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x0 + 0.5, top + 0.5, t - 1, d - 1);
      }
    }
  }
  return c;
}

