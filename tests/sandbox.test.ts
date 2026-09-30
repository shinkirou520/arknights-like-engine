import { describe, expect, it } from 'vitest';
import { Battle } from '../src/core/battle';
import { battle, content, enemy, level, op, runFor } from './helpers';

describe('sandbox levels', () => {
  it('the built-in sandbox is not part of the main line', () => {
    const sb = content.levels.get('sandbox')!;
    expect(sb.category).toBe('sandbox');
    expect([...content.levels.values()].filter((l) => l.category === 'main').map((l) => l.id)).toEqual(['1-1', '1-2', '1-3', '1-4']);
  });

  it('never ends and never loses life', () => {
    const lvl = level({ tiles: ['S...G'], category: 'sandbox', lifePoints: 1, waves: [{ time: 0, enemy: 'e', route: 'r', count: 3 }] });
    const b = battle(lvl, [], [enemy({ id: 'e', speed: 3 })]);
    runFor(b, 30);
    expect(b.leaked).toBe(3);
    expect(b.life).toBe(1);
    expect(b.status).toBe('running');
  });

  it('tools: spawn any enemy, refill cost, reset cooldowns, clear the field', () => {
    const b = new Battle(content.levels.get('sandbox')!, content);
    expect(b.spawn('breaker', 'north')).toBe(true);
    expect(b.spawn('nope', 'north')).toBe(false);
    expect(b.spawn('soldier', 'nope')).toBe(false);
    b.cost = 0;
    b.refillCost();
    expect(b.cost).toBe(b.level.maxCost);
    const v = b.deploy('vanguard', 3, 2, 'left')!;
    b.retreat(v.uid);
    expect(b.slots.find((s) => s.def.id === 'vanguard')!.cooldown).toBeGreaterThan(0);
    b.resetCooldowns();
    expect(b.slots.find((s) => s.def.id === 'vanguard')!.cooldown).toBe(0);
    const g = b.deploy('guard', 4, 2, 'left')!;
    b.resetCooldowns();
    expect(g.sp).toBe(g.skill!.spCost);
    b.clearEnemies();
    expect(b.enemies).toEqual([]);
    expect(b.kills).toBe(0);
  });

  it('spawns at a chosen red gate; walkers path to the nearest blue gate, flyers go straight', () => {
    const b = new Battle(content.levels.get('sandbox')!, content);
    const gates = b.spawnPoints();
    expect(gates).toEqual([{ x: 0, y: 2 }, { x: 0, y: 6 }]);
    expect(b.spawnAt('soldier', gates[1])).toBe(true);
    expect(b.spawnAt('drone', gates[0])).toBe(true);
    expect(b.spawnAt('soldier', { x: 3, y: 3 })).toBe(false);
    expect(b.spawnAt('nope', gates[0])).toBe(false);
    const [walker, flyer] = b.enemies;
    expect(walker.path[0]).toMatchObject({ x: 0.5, y: 6.5 });
    expect(walker.path.at(-1)).toMatchObject({ x: 14.5, y: 6.5 });
    expect(flyer.path).toHaveLength(2);
    expect(flyer.path.at(-1)).toMatchObject({ x: 14.5, y: 2.5 });
  });

  it('main levels still end normally', () => {
    const lvl = level({ tiles: ['S...G'], lifePoints: 1, waves: [{ time: 0, enemy: 'e', route: 'r' }] });
    const b = battle(lvl, [op({ id: 'x' })], [enemy({ id: 'e', speed: 3 })]);
    expect(b.runToEnd(30)).toBe('lost');
  });
});
