import type { Cell, Grid } from '../core/grid';
import type { TileChar } from '../data/schema';

/** Tile elevation in tile units (raised blocks are drawn with a front face). */
export const ELEVATION: Record<TileChar, number> = { '.': 0, '=': 0, S: 0, G: 0, '^': 0.24, '#': 0.4 };
/** Vertical foreshortening of the ground plane (1 = straight top-down). */
export const DEPTH = 0.8;

/** Tile rectangle, right / bottom exclusive. */
export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type Pad = [top: number, right: number, bottom: number, left: number];

/**
 * The part of a map that matters for play: everything except the outer wall rows and columns.
 * Fitting this instead of the whole grid lets the walls run under the HUD and makes tiles much
 * bigger on phones.
 */
export function playBounds(grid: Grid): Bounds {
  const b: Bounds = { x0: grid.width, y0: grid.height, x1: 0, y1: 0 };
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      if (grid.tile(x, y) === '#') continue;
      b.x0 = Math.min(b.x0, x);
      b.y0 = Math.min(b.y0, y);
      b.x1 = Math.max(b.x1, x + 1);
      b.y1 = Math.max(b.y1, y + 1);
    }
  }
  return b.x1 > b.x0 ? b : { x0: 0, y0: 0, x1: grid.width, y1: grid.height };
}

/**
 * Projection from grid coordinates (x right, y down, z up in tile units) to canvas pixels.
 * The ground plane is squashed vertically and raised things are shifted up, giving a 2.5D look.
 */
export class View {
  tile = 48;
  ox = 0;
  oy = 0;
  dpr = 1;
  width = 0;
  height = 0;

  get depth(): number {
    return this.tile * DEPTH;
  }

  /** Fit the whole grid into the canvas at its current CSS size (reads layout). */
  layout(canvas: HTMLCanvasElement, gridW: number, gridH: number, pad?: Pad): void {
    const rect = canvas.getBoundingClientRect();
    this.layoutSize(canvas, rect.width, rect.height, { x0: 0, y0: 0, x1: gridW, y1: gridH }, pad);
  }

  /**
   * Fit `area` (tiles) into the canvas, leaving `pad` CSS px free on each side for HUD elements.
   * The CSS size comes from the caller (e.g. a ResizeObserver) so no layout has to be forced;
   * `maxDpr` caps the backing-store resolution, as fill rate is the main cost on high-DPI phones.
   */
  layoutSize(canvas: HTMLCanvasElement, cssW: number, cssH: number, area: Bounds, pad: Pad = [12, 12, 12, 12], maxDpr = 2): void {
    this.dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(cssW * this.dpr));
    const h = Math.max(1, Math.round(cssH * this.dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    this.width = w;
    this.height = h;
    const [pt, pr, pb, pl] = pad.map((p) => p * this.dpr);
    const availW = Math.max(40, w - pl - pr);
    const availH = Math.max(40, h - pt - pb);
    const cols = area.x1 - area.x0;
    // Rows × depth plus headroom for a unit standing on a raised tile in the first row.
    const rows = (area.y1 - area.y0) * DEPTH + 0.5;
    const tile = Math.floor(Math.min(availW / cols, availH / rows));
    // Tiny maps would otherwise fill a desktop screen with giant tiles.
    this.tile = Math.max(10, Math.min(tile, Math.round(132 * this.dpr)));
    this.ox = Math.floor(pl + (availW - this.tile * cols) / 2 - area.x0 * this.tile);
    this.oy = Math.floor(pt + (availH - this.tile * rows) / 2 + this.tile * 0.5 - area.y0 * this.depth);
  }

  sx(x: number): number {
    return this.ox + x * this.tile;
  }

  sy(y: number, z = 0): number {
    return this.oy + y * this.depth - z * this.tile;
  }

  /** Canvas pixels → CSS pixels relative to the canvas. */
  css(px: number): number {
    return px / this.dpr;
  }

  /** The front-most tile whose (possibly raised) top face contains the CSS point. */
  cellAt(cssX: number, cssY: number, grid: Grid): Cell | null {
    const px = cssX * this.dpr;
    const py = cssY * this.dpr;
    const x = Math.floor((px - this.ox) / this.tile);
    if (x < 0 || x >= grid.width) return null;
    for (let y = grid.height - 1; y >= 0; y--) {
      const z = ELEVATION[grid.tile(x, y)];
      const top = this.sy(y, z);
      if (py >= top && py < top + this.depth) return { x, y };
    }
    return null;
  }

  /** CSS point → fractional ground-plane coordinates (ignores elevation). */
  groundPoint(cssX: number, cssY: number, z = 0): { x: number; y: number } {
    return { x: (cssX * this.dpr - this.ox) / this.tile, y: (cssY * this.dpr - this.oy + z * this.tile) / this.depth };
  }
}
