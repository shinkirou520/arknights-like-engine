import type { TileChar } from '../data/schema';

export interface Cell {
  x: number;
  y: number;
}

export const cellKey = (x: number, y: number): number => y * 1024 + x;

export class Grid {
  readonly width: number;
  readonly height: number;
  private readonly tiles: TileChar[][];

  constructor(rows: string[]) {
    this.height = rows.length;
    this.width = rows[0]?.length ?? 0;
    this.tiles = rows.map((r) => [...r] as TileChar[]);
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  tile(x: number, y: number): TileChar {
    return this.inBounds(x, y) ? this.tiles[y][x] : '#';
  }

  walkable(x: number, y: number): boolean {
    const t = this.tile(x, y);
    return t === '.' || t === '=' || t === 'S' || t === 'G';
  }

  /** Which kind of operator may stand on this tile. */
  deployable(x: number, y: number): 'melee' | 'ranged' | null {
    const t = this.tile(x, y);
    if (t === '.') return 'melee';
    if (t === '^') return 'ranged';
    return null;
  }
}
