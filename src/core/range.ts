import type { Direction } from '../data/schema';
import type { Cell } from './grid';

/** Parse an ASCII range (facing right) into offsets relative to the `O` tile. */
export function parseRange(rows: string[]): Cell[] {
  let ox = 0;
  let oy = 0;
  rows.forEach((row, y) => {
    const x = row.indexOf('O');
    if (x >= 0) {
      ox = x;
      oy = y;
    }
  });
  const out: Cell[] = [];
  rows.forEach((row, y) => {
    [...row].forEach((c, x) => {
      if (c === 'x' || c === 'X' || c === 'O') out.push({ x: x - ox, y: y - oy });
    });
  });
  return out;
}

/** Rotate a right-facing offset to the given facing (screen coords, y down). */
export function rotate(off: Cell, dir: Direction): Cell {
  switch (dir) {
    case 'right':
      return { x: off.x, y: off.y };
    case 'down':
      return { x: -off.y, y: off.x };
    case 'left':
      return { x: -off.x, y: -off.y };
    case 'up':
      return { x: off.y, y: -off.x };
  }
}

export function rangeCells(offsets: Cell[], origin: Cell, dir: Direction): Cell[] {
  return offsets.map((o) => {
    const r = rotate(o, dir);
    return { x: origin.x + r.x, y: origin.y + r.y };
  });
}
