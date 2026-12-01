import type { Cell, Grid } from '../core/grid';
import type { TileChar } from '../data/schema';

/** Tile elevation in tile units (raised blocks are drawn with a front face). */
export const ELEVATION: Record<TileChar, number> = { '.': 0, '=': 0, S: 0, G: 0, '^': 0.22, '#': 0.42 };
/** Vertical foreshortening of the ground plane (1 = straight top-down). */
export const DEPTH = 0.8;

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

  /**
   * Fit a gridW × gridH map into the canvas, leaving `pad` CSS px of margin on each side
   * (top/right/bottom/left) for HUD elements.
   */
  layout(canvas: HTMLCanvasElement, gridW: number, gridH: number, pad: [number, number, number, number] = [12, 12, 12, 12]): void {
    const rect = canvas.getBoundingClientRect();
    this.layoutSize(canvas, rect.width, rect.height, gridW, gridH, pad);
  }

  /**
   * Same as `layout`, with the canvas' CSS size supplied by the caller (e.g. from a
   * ResizeObserver) so no layout has to be forced. `maxDpr` caps the backing-store resolution:
   * fill rate is the main rendering cost on high-DPI phones.
   */
  layoutSize(
    canvas: HTMLCanvasElement,
    cssW: number,
    cssH: number,
    gridW: number,
    gridH: number,
    pad: [number, number, number, number] = [12, 12, 12, 12],
    maxDpr = 2,
  ): void {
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
    // Height needed: rows × depth + the tallest block rising above row 0.
    const tile = Math.floor(Math.min(availW / gridW, availH / (gridH * DEPTH + 0.5)));
    this.tile = Math.max(10, tile);
    this.ox = Math.floor(pl + (availW - this.tile * gridW) / 2);
    this.oy = Math.floor(pt + (availH - this.tile * (gridH * DEPTH + 0.5)) / 2 + this.tile * 0.5);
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
