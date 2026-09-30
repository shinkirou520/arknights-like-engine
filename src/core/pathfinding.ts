import type { Checkpoint } from '../data/schema';
import { cellKey, type Cell, type Grid } from './grid';

export interface Waypoint {
  x: number;
  y: number;
  /** Seconds to idle on arrival. */
  wait: number;
}

const DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

/** Tiny extra cost per turn so equally short paths prefer fewer corners (no zig-zag staircases). */
const TURN_PENALTY = 0.001;

/** 4-directional A* over walkable tiles. Returns the cell list including both ends, or null. */
export function findPath(grid: Grid, from: Cell, to: Cell): Cell[] | null {
  if (!grid.walkable(from.x, from.y) || !grid.walkable(to.x, to.y)) return null;
  const h = (x: number, y: number) => Math.abs(x - to.x) + Math.abs(y - to.y);
  // Search state is (cell, arrival direction) so the turn penalty is exact; dir 4 = start.
  const stateKey = (x: number, y: number, d: number) => cellKey(x, y) * 5 + d;
  const open: { x: number; y: number; d: number; f: number; g: number; order: number }[] = [
    { x: from.x, y: from.y, d: 4, f: h(from.x, from.y), g: 0, order: 0 },
  ];
  const cameFrom = new Map<number, number>();
  const gScore = new Map<number, number>([[stateKey(from.x, from.y, 4), 0]]);
  let order = 1;

  while (open.length) {
    // Small grids: a linear scan is simpler than a heap and fast enough. Ties break by insertion order for determinism.
    let best = 0;
    for (let i = 1; i < open.length; i++) {
      const a = open[i];
      const b = open[best];
      if (a.f < b.f || (a.f === b.f && a.order < b.order)) best = i;
    }
    const cur = open.splice(best, 1)[0];
    const curKey = stateKey(cur.x, cur.y, cur.d);
    if (cur.g > (gScore.get(curKey) ?? Infinity)) continue;
    if (cur.x === to.x && cur.y === to.y) {
      const path: Cell[] = [];
      let k: number | undefined = curKey;
      while (k !== undefined) {
        const c = Math.floor(k / 5);
        path.push({ x: c % 1024, y: Math.floor(c / 1024) });
        k = cameFrom.get(k);
      }
      return path.reverse();
    }
    DIRS.forEach(([dx, dy], d) => {
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      if (!grid.walkable(nx, ny)) return;
      const nk = stateKey(nx, ny, d);
      const g = cur.g + 1 + (cur.d !== 4 && cur.d !== d ? TURN_PENALTY : 0);
      if (g < (gScore.get(nk) ?? Infinity)) {
        gScore.set(nk, g);
        cameFrom.set(nk, curKey);
        open.push({ x: nx, y: ny, d, g, f: g + h(nx, ny), order: order++ });
      }
    });
  }
  return null;
}

/** Drop interior points that lie on a straight line so enemies move in smooth segments. */
function simplify(cells: Cell[]): Cell[] {
  if (cells.length <= 2) return cells;
  const out = [cells[0]];
  for (let i = 1; i < cells.length - 1; i++) {
    const a = out[out.length - 1];
    const b = cells[i];
    const c = cells[i + 1];
    const collinear = (b.x - a.x) * (c.y - b.y) === (b.y - a.y) * (c.x - b.x);
    if (!collinear) out.push(b);
  }
  out.push(cells[cells.length - 1]);
  return out;
}

export interface RoutePathError {
  segment: number;
  from: Cell;
  to: Cell;
}

/**
 * Expand route checkpoints into tile-center waypoints.
 * Walking routes are routed with A* between checkpoints; flying routes go straight.
 */
export function buildRoutePath(
  grid: Grid,
  checkpoints: Checkpoint[],
  motion: 'walk' | 'fly',
): { path: Waypoint[] } | { error: RoutePathError } {
  const center = (c: Cell, wait = 0): Waypoint => ({ x: c.x + 0.5, y: c.y + 0.5, wait });
  const out: Waypoint[] = [center(checkpoints[0], checkpoints[0].wait)];
  for (let i = 1; i < checkpoints.length; i++) {
    const a = checkpoints[i - 1];
    const b = checkpoints[i];
    if (motion === 'fly') {
      out.push(center(b, b.wait));
      continue;
    }
    const cells = findPath(grid, a, b);
    if (!cells) return { error: { segment: i, from: a, to: b } };
    const simple = simplify(cells);
    for (let j = 1; j < simple.length; j++) {
      out.push(center(simple[j], j === simple.length - 1 ? b.wait : 0));
    }
  }
  return { path: out };
}

export function pathLength(path: Waypoint[]): number {
  let d = 0;
  for (let i = 1; i < path.length; i++) d += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  return d;
}
