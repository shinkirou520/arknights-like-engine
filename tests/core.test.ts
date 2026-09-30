import { describe, expect, it } from 'vitest';
import { computeDamage } from '../src/core/combat';
import { Grid } from '../src/core/grid';
import { buildRoutePath, findPath } from '../src/core/pathfinding';
import { parseRange, rangeCells } from '../src/core/range';
import { Stats, baseStats } from '../src/core/stats';
import { WaveSpawner } from '../src/core/waves';
import { WaveDef } from '../src/data/schema';

describe('damage formula', () => {
  it('physical subtracts DEF with a 5% floor', () => {
    expect(computeDamage(500, 'physical', 200, 0)).toBe(300);
    expect(computeDamage(500, 'physical', 1000, 0)).toBe(25);
  });
  it('arts is reduced by RES percent with a 5% floor', () => {
    expect(computeDamage(500, 'arts', 999, 20)).toBe(400);
    expect(computeDamage(500, 'arts', 0, 100)).toBe(25);
  });
  it('true damage ignores defenses', () => {
    expect(computeDamage(500, 'true', 999, 90)).toBe(500);
  });
});

describe('range', () => {
  const offsets = parseRange(['xx', 'Oxx']);
  it('parses relative to O', () => {
    expect(offsets).toContainEqual({ x: 0, y: 0 });
    expect(offsets).toContainEqual({ x: 2, y: 0 });
    expect(offsets).toContainEqual({ x: 1, y: -1 });
    expect(offsets).toHaveLength(5);
  });
  it('rotates to every facing', () => {
    const at = { x: 5, y: 5 };
    expect(rangeCells(offsets, at, 'left')).toContainEqual({ x: 3, y: 5 });
    expect(rangeCells(offsets, at, 'down')).toContainEqual({ x: 5, y: 7 });
    expect(rangeCells(offsets, at, 'up')).toContainEqual({ x: 5, y: 3 });
    expect(rangeCells(offsets, at, 'up')).toContainEqual({ x: 4, y: 4 });
  });
});

describe('pathfinding', () => {
  const grid = new Grid(['S.#.G', '..#..', '.....']);
  it('routes around walls', () => {
    const p = findPath(grid, { x: 0, y: 0 }, { x: 4, y: 0 })!;
    expect(p[0]).toEqual({ x: 0, y: 0 });
    expect(p[p.length - 1]).toEqual({ x: 4, y: 0 });
    expect(p.length).toBe(9);
    expect(p.every((c) => grid.walkable(c.x, c.y))).toBe(true);
  });
  it('reports unreachable segments', () => {
    const walled = new Grid(['S#G']);
    const r = buildRoutePath(walled, [{ x: 0, y: 0, wait: 0 }, { x: 2, y: 0, wait: 0 }], 'walk');
    expect('error' in r).toBe(true);
    const fly = buildRoutePath(walled, [{ x: 0, y: 0, wait: 0 }, { x: 2, y: 0, wait: 0 }], 'fly');
    expect('path' in fly && fly.path).toHaveLength(2);
  });
  it('collapses straight runs into corners only', () => {
    const r = buildRoutePath(grid, [{ x: 0, y: 0, wait: 0 }, { x: 4, y: 0, wait: 2 }], 'walk');
    if (!('path' in r)) throw new Error('expected path');
    expect(r.path.map((w) => [w.x - 0.5, w.y - 0.5])).toEqual([
      [0, 0],
      [0, 2],
      [4, 2],
      [4, 0],
    ]);
    expect(r.path[r.path.length - 1].wait).toBe(2);
  });
});

describe('stats', () => {
  it('stacks add → pct → mul', () => {
    const s = new Stats(baseStats({ atk: 100 }));
    s.add({ stat: 'atk', mode: 'add', value: 50, source: 'a', remaining: Infinity });
    s.add({ stat: 'atk', mode: 'pct', value: 0.5, source: 'b', remaining: Infinity });
    s.add({ stat: 'atk', mode: 'pct', value: 0.5, source: 'b2', remaining: Infinity });
    s.add({ stat: 'atk', mode: 'mul', value: 1.5, source: 'c', remaining: 1 });
    expect(s.get('atk')).toBe(450);
    s.tick(1);
    expect(s.get('atk')).toBe(300);
    s.removeSource('b');
    s.removeSource('b2');
    expect(s.get('atk')).toBe(150);
  });
  it('refreshes instead of stacking a modifier from the same source', () => {
    const s = new Stats(baseStats({ atk: 100 }));
    s.add({ stat: 'atk', mode: 'pct', value: 0.5, source: 'aura', remaining: 0.3 });
    s.add({ stat: 'atk', mode: 'pct', value: 0.5, source: 'aura', remaining: 0.3 });
    expect(s.get('atk')).toBe(150);
    s.tick(0.2);
    s.add({ stat: 'atk', mode: 'pct', value: 0.5, source: 'aura', remaining: 0.3 });
    s.tick(0.2);
    expect(s.get('atk')).toBe(150);
  });
  it('turns attack speed into cooldown', () => {
    const s = new Stats(baseStats({ attackInterval: 1.2 }));
    s.add({ stat: 'aspd', mode: 'add', value: 100, source: 'x', remaining: Infinity });
    expect(s.attackCooldown()).toBeCloseTo(0.6);
  });
});

describe('wave spawner', () => {
  it('expands counts and orders by time', () => {
    const w = new WaveSpawner([
      WaveDef.parse({ time: 5, enemy: 'b', route: 'r' }),
      WaveDef.parse({ time: 0, enemy: 'a', route: 'r', count: 3, interval: 2 }),
    ]);
    expect(w.total).toBe(4);
    expect(w.due(0).map((e) => e.enemy)).toEqual(['a']);
    expect(w.due(4.5).map((e) => e.time)).toEqual([2, 4]);
    expect(w.due(5).map((e) => e.enemy)).toEqual(['b']);
    expect(w.done).toBe(true);
  });
});
