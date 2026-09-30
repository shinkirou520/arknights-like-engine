import { describe, expect, it } from 'vitest';
import { Battle } from '../src/core/battle';
import type { BattleEvent } from '../src/core/events';
import { normalizePlan, planRunner } from '../src/core/plan';
import { battle, builtin, content, enemy, level, op, plan, runFor } from './helpers';

const lane = ['S......G'];

/** Damage dealt to enemies (test enemies also swing at operators for 0). */
const isEnemyHit = (b: Battle, e: BattleEvent): e is Extract<BattleEvent, { type: 'damage' }> =>
  e.type === 'damage' && !b.operators.some((o) => o.uid === e.uid);

describe('blocking', () => {
  it('respects block count and enemy weight', () => {
    const lvl = level({
      tiles: lane,
      waves: [
        { time: 0, enemy: 'big', route: 'r' },
        { time: 0.5, enemy: 'small', route: 'r' },
        { time: 1, enemy: 'small', route: 'r' },
      ],
    });
    const b = battle(lvl, [op({ id: 'wall', blockCount: 3, atk: 0 })], [
      enemy({ id: 'big', blockCost: 2 }),
      enemy({ id: 'small' }),
    ]);
    b.deploy('wall', 3, 0, 'left');
    runFor(b, 10);
    const wall = b.operators[0];
    expect(wall.blocked.map((e) => e.def.id)).toEqual(['big', 'small']);
    // The third enemy does not fit and walks on to the goal.
    expect(b.leaked).toBe(1);
  });

  it('releases enemies when the blocker retreats and refunds half the cost', () => {
    const lvl = level({
      tiles: lane,
      initialCost: 20,
      costRegen: 0,
      waves: [
        { time: 0, enemy: 'e', route: 'r' },
        { time: 100, enemy: 'e', route: 'r' },
      ],
    });
    const b = battle(lvl, [op({ id: 'g', cost: 10, blockCount: 1, atk: 0, redeployTime: 5 })], [enemy({ id: 'e' })]);
    const g = b.deploy('g', 3, 0, 'left')!;
    runFor(b, 4);
    expect(g.blocked).toHaveLength(1);
    const blocked = g.blocked[0];
    b.retreat(g.uid);
    expect(blocked.blockedBy).toBeNull();
    expect(b.cost).toBe(15);
    expect(b.canDeploy('g', 3, 0)).toBe('再部署冷却中');
    runFor(b, 5.1);
    expect(b.slots[0].cooldown).toBe(0);
  });

  it('never blocks or melee-hits flying enemies', () => {
    const lvl = level({ tiles: lane, waves: [{ time: 0, enemy: 'bird', route: 'r' }] });
    const b = battle(lvl, [op({ id: 'g', blockCount: 3 })], [enemy({ id: 'bird', motion: 'fly' })]);
    b.deploy('g', 3, 0, 'left');
    runFor(b, 10);
    expect(b.leaked).toBe(1);
    expect(b.kills).toBe(0);
  });
});

describe('combat', () => {
  it('kills an enemy with the expected number of hits', () => {
    const lvl = level({ tiles: lane, waves: [{ time: 0, enemy: 'e', route: 'r' }] });
    const b = battle(lvl, [op({ id: 'g', blockCount: 1, atk: 300, attackInterval: 1 })], [
      enemy({ id: 'e', hp: 1000, def: 100 }),
    ]);
    b.deploy('g', 1, 0, 'left');
    const hits: number[] = [];
    const collect = () => {
      for (const e of b.drainEvents()) if (isEnemyHit(b, e)) hits.push(e.amount);
    };
    b.runToEnd(60, collect);
    collect();
    expect(b.status).toBe('won');
    expect(hits).toEqual([200, 200, 200, 200, 200]);
  });

  it('healers top up the most injured ally', () => {
    const lvl = level({ tiles: ['S.....G', '##^####'], waves: [{ time: 30, enemy: 'e', route: 'r' }] });
    const b = battle(
      lvl,
      [
        op({ id: 'a', atk: 0 }),
        op({ id: 'c', atk: 0 }),
        op({ id: 'm', position: 'ranged', attackType: 'heal', atk: 200, range: ['xxx', '.O.'] }),
      ],
      [enemy({ id: 'e' })],
    );
    const a = b.deploy('a', 1, 0, 'right')!;
    const c = b.deploy('c', 3, 0, 'right')!;
    b.deploy('m', 2, 1, 'right');
    a.hp = 500;
    c.hp = 900;
    b.tick();
    expect(a.hp).toBe(700);
    expect(c.hp).toBe(900);
  });
});

describe('skills', () => {
  it('auto skill fires when SP is full, buffs for its duration, then reverts', () => {
    const sniper = builtin('sniper');
    const lvl = level({ tiles: ['S.....G', '#^#####'], waves: [{ time: 0, enemy: 'e', route: 'r' }] });
    const b = battle(lvl, [sniper], [enemy({ id: 'e', hp: 1e9, speed: 0.1 })]);
    const s = b.deploy('sniper', 1, 1, 'up')!;
    const base = s.stats.attackCooldown();
    const startAt = sniper.skills[0].spCost - sniper.skills[0].initialSp;
    runFor(b, startAt - 0.1);
    expect(s.skillActive).toBe(false);
    runFor(b, 0.2);
    expect(s.skillActive).toBe(true);
    expect(s.stats.attackCooldown()).toBeLessThan(base);
    runFor(b, sniper.skills[0].duration);
    expect(s.skillActive).toBe(false);
    expect(s.stats.attackCooldown()).toBeCloseTo(base);
  });

  it('strike skill empowers exactly one attack after enough hits', () => {
    const guard = builtin('guard');
    const lvl = level({ tiles: lane, waves: [{ time: 0, enemy: 'e', route: 'r' }] });
    const b = battle(lvl, [guard], [enemy({ id: 'e', hp: 1e9, def: 0 })]);
    b.deploy('guard', 1, 0, 'left');
    const hits: number[] = [];
    runFor(b, 1);
    b.drainEvents();
    for (let i = 0; i < 30 * 8; i++) {
      b.tick();
      for (const e of b.drainEvents()) if (isEnemyHit(b, e)) hits.push(Math.round(e.amount));
    }
    const strong = Math.round(guard.atk * (1 + 1.2));
    expect(hits.slice(0, 6)).toEqual([guard.atk, guard.atk, guard.atk, strong, guard.atk, guard.atk]);
  });

  it('manual skill only activates when ready and grants cost', () => {
    const v = builtin('vanguard');
    const lvl = level({ tiles: lane, initialCost: 10, costRegen: 0, waves: [{ time: 100, enemy: 'e', route: 'r' }] });
    const b = battle(lvl, [v], [enemy({ id: 'e' })]);
    const u = b.deploy('vanguard', 2, 0, 'left')!;
    expect(b.activateSkill(u.uid)).toBe(false);
    runFor(b, v.skills[0].spCost - v.skills[0].initialSp + 0.05);
    expect(b.activateSkill(u.uid)).toBe(true);
    expect(b.cost).toBe(12);
    expect(u.sp).toBe(0);
  });

  it('timed debuffs on enemies outlive an instant skill', () => {
    const caster = builtin('caster');
    const lvl = level({ tiles: ['S.....G', '#^#####'], waves: [{ time: 0, enemy: 'e', route: 'r' }] });
    const s0 = caster.skills[0];
    const b = battle(lvl, [{ ...caster, skills: [{ ...s0, initialSp: s0.spCost }] }], [
      enemy({ id: 'e', hp: 1e9, speed: 0.5 }),
    ]);
    const c = b.deploy('caster', 1, 1, 'up')!;
    runFor(b, 1);
    expect(b.activateSkill(c.uid)).toBe(true);
    const e = b.enemies[0];
    expect(e.stats.get('speed')).toBeCloseTo(0.3);
    runFor(b, 3.1);
    expect(e.stats.get('speed')).toBeCloseTo(0.5);
  });
});

describe('full battles', () => {
  const runLevel = (id: string) => {
    const { squad, steps } = normalizePlan(plan(id));
    const b = new Battle(content.levels.get(id)!, content, { squad });
    const status = b.runToEnd(600, planRunner(steps));
    return { status, life: b.life, kills: b.kills, time: b.time };
  };

  it('1-2 without any deployment is lost', () => {
    const b = new Battle(content.levels.get('1-2')!, content);
    expect(b.runToEnd(600)).toBe('lost');
  });

  it('scripted 1-1 is won without leaks and replays identically', () => {
    const first = runLevel('1-1');
    expect(first.status).toBe('won');
    expect(first.life).toBe(3);
    expect(runLevel('1-1')).toEqual(first);
  });

  it.each(['1-2', '1-3', '1-4'])('scripted %s is won', (id) => {
    expect(runLevel(id).status).toBe('won');
  });
});
