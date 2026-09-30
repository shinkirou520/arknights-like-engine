import { describe, expect, it } from 'vitest';
import type { BattleEvent } from '../src/core/events';
import { OperatorDef, type EffectSpec } from '../src/data/schema';
import { battle, enemy, level, op, runFor } from './helpers';

const lane = ['S......G', '#^^^^^##'];
const oneWave = (enemyId = 'e', time = 0) => [{ time, enemy: enemyId, route: 'r' }];

/** Operator whose only skill is ready immediately. */
function withSkill(id: string, effects: EffectSpec[], extra: Partial<OperatorDef> = {}, duration = 0): OperatorDef {
  return op({
    id,
    skills: [{ name: id, spType: 'auto', trigger: 'manual', spCost: 1, initialSp: 1, duration, description: '', strike: false, effects }],
    ...extra,
  });
}

function collect(b: ReturnType<typeof battle>, seconds: number): BattleEvent[] {
  const out: BattleEvent[] = [];
  const end = b.time + seconds;
  while (b.time < end - 1e-9 && b.status === 'running') {
    b.tick();
    out.push(...b.drainEvents());
  }
  return out;
}

describe('schema', () => {
  it('rejects unknown keys so typos surface', () => {
    const r = OperatorDef.safeParse({
      id: 'x', name: 'x', class: 'guard', position: 'melee', cost: 1, hp: 1, atk: 1, attackInterval: 1, range: ['O'],
      blockcount: 2,
    });
    expect(r.success).toBe(false);
  });

  it('only accepts lowercase ids', () => {
    const base = { name: 'x', class: 'guard', position: 'melee', cost: 1, hp: 1, atk: 1, attackInterval: 1, range: ['O'] };
    expect(OperatorDef.safeParse({ ...base, id: 'Big_Guard' }).success).toBe(false);
    expect(OperatorDef.safeParse({ ...base, id: 'big-guard' }).success).toBe(true);
  });
});

describe('statuses', () => {
  it('stun holds an enemy in place for its duration', () => {
    const lvl = level({ tiles: lane, waves: oneWave() });
    const b = battle(lvl, [withSkill('st', [{ type: 'applyStatus', status: 'stun', duration: 2, target: 'allEnemies' }], { position: 'ranged' })], [enemy({ id: 'e', speed: 1 })]);
    const u = b.deploy('st', 1, 1, 'up')!;
    runFor(b, 0.5);
    expect(b.activateSkill(u.uid)).toBe(true);
    const e = b.enemies[0];
    const x = e.x;
    runFor(b, 1.9);
    expect(e.x).toBeCloseTo(x);
    runFor(b, 0.5);
    expect(e.x).toBeGreaterThan(x + 0.2);
  });

  it('immune enemies ignore stun and slow', () => {
    const lvl = level({ tiles: lane, waves: oneWave() });
    const b = battle(
      lvl,
      [withSkill('st', [
        { type: 'applyStatus', status: 'stun', duration: 5, target: 'allEnemies' },
        { type: 'modifyStat', stat: 'speed', value: -0.9, target: 'allEnemies', duration: 5 },
      ], { position: 'ranged' })],
      [enemy({ id: 'e', speed: 1, immunities: ['stun', 'slow'] })],
    );
    const u = b.deploy('st', 1, 1, 'up')!;
    runFor(b, 0.5);
    b.activateSkill(u.uid);
    const e = b.enemies[0];
    expect(e.hasStatus('stun')).toBe(false);
    expect(e.stats.get('speed')).toBe(1);
  });

  it('silenced operators cannot use skills', () => {
    const lvl = level({ tiles: lane, waves: oneWave('e', 50) });
    const b = battle(lvl, [withSkill('s', [{ type: 'gainCost', amount: 1 }])], [enemy({ id: 'e' })]);
    const u = b.deploy('s', 1, 0, 'right')!;
    u.statuses.set('silence', 1);
    expect(b.activateSkill(u.uid)).toBe(false);
    runFor(b, 1.1);
    expect(b.activateSkill(u.uid)).toBe(true);
  });
});

describe('damage modifiers', () => {
  it('shields absorb damage before HP', () => {
    const lvl = level({ tiles: lane, waves: oneWave() });
    const b = battle(lvl, [op({ id: 'g', blockCount: 1, atk: 300 })], [
      enemy({ id: 'e', hp: 1000, def: 0, talents: [{ name: 't', description: '', effects: [{ type: 'shield', target: 'self', amount: 500 }] }] }),
    ]);
    b.deploy('g', 1, 0, 'left');
    // First hit lands once the enemy walks into the block (~0.4s), the second a second later.
    const ev = collect(b, 1.5);
    const e = b.enemies[0];
    expect(ev.filter((x) => x.type === 'absorb').map((x) => x.type === 'absorb' && x.amount)).toEqual([300, 200]);
    expect(e.hp).toBe(900);
  });

  it('dodge evades attacks but not true damage', () => {
    const lvl = level({ tiles: lane, waves: oneWave() });
    const dodgy = enemy({ id: 'e', hp: 1e6, talents: [{ name: 'd', description: '', effects: [{ type: 'modifyStat', stat: 'dodge', mode: 'add', value: 1 }] }] });
    const b1 = battle(lvl, [op({ id: 'g', blockCount: 1, atk: 100 })], [dodgy]);
    b1.deploy('g', 1, 0, 'left');
    runFor(b1, 5);
    expect(b1.enemies[0].hp).toBe(1e6);
    const b2 = battle(lvl, [op({ id: 'g', blockCount: 1, atk: 100, attackType: 'true' })], [dodgy]);
    b2.deploy('g', 1, 0, 'left');
    runFor(b2, 5);
    expect(b2.enemies[0].hp).toBeLessThan(1e6);
  });

  it('crits multiply ATK and multi-hit attacks strike several times', () => {
    const lvl = level({ tiles: lane, waves: oneWave() });
    const talents = [{ name: 't', description: '', effects: [
      { type: 'modifyStat', stat: 'critRate', mode: 'add', value: 1 },
      { type: 'modifyStat', stat: 'hits', mode: 'add', value: 1 },
    ] }];
    const b = battle(lvl, [op({ id: 'g', blockCount: 1, atk: 100, talents })], [enemy({ id: 'e', hp: 1e6, def: 0 })]);
    b.deploy('g', 1, 0, 'left');
    const hits = collect(b, 0.9).filter((x): x is Extract<BattleEvent, { type: 'damage' }> => x.type === 'damage' && x.amount > 0);
    expect(hits.map((h) => [Math.round(h.amount), h.crit])).toEqual([[160, true], [160, true]]);
  });

  it('lifesteal heals the attacker', () => {
    const lvl = level({ tiles: lane, waves: oneWave() });
    const talents = [{ name: 't', description: '', effects: [{ type: 'modifyStat', stat: 'lifesteal', mode: 'add', value: 0.5 }] }];
    const b = battle(lvl, [op({ id: 'g', blockCount: 1, atk: 200, talents })], [enemy({ id: 'e', hp: 1e6, def: 0 })]);
    const g = b.deploy('g', 1, 0, 'left')!;
    g.hp = 500;
    runFor(b, 0.9);
    expect(g.hp).toBe(600);
  });

  it('setAttackType switches damage to arts', () => {
    const lvl = level({ tiles: lane, waves: oneWave() });
    const b = battle(lvl, [withSkill('g', [{ type: 'setAttackType', attackType: 'arts' }], { blockCount: 1, atk: 100 }, 10)], [
      enemy({ id: 'e', hp: 1e6, def: 1000, res: 50 }),
    ]);
    const g = b.deploy('g', 1, 0, 'left')!;
    b.activateSkill(g.uid);
    const hits = collect(b, 0.9).filter((x): x is Extract<BattleEvent, { type: 'damage' }> => x.type === 'damage' && x.amount > 0);
    expect(hits[0].kind).toBe('arts');
    expect(hits[0].amount).toBe(50);
  });
});

describe('hooks and timers', () => {
  it('onHit chain bounces to nearby enemies with falloff', () => {
    const lvl = level({ tiles: lane, waves: [{ time: 0, enemy: 'e', route: 'r', count: 3, interval: 0.4 }] });
    const talents = [{ name: 'c', description: '', effects: [{ type: 'onHit', effects: [{ type: 'chain', bounces: 2, falloff: 0.5, radius: 2 }] }] }];
    const b = battle(lvl, [op({ id: 'g', blockCount: 3, atk: 100, talents })], [enemy({ id: 'e', hp: 1e6, def: 0 })]);
    runFor(b, 1.5);
    b.deploy('g', 2, 0, 'left');
    const ev = collect(b, 0.05);
    const dmg = ev.filter((x): x is Extract<BattleEvent, { type: 'damage' }> => x.type === 'damage' && x.amount > 0).map((x) => x.amount);
    expect(dmg).toEqual([100, 50, 25]);
    expect(ev.filter((x) => x.type === 'chain')).toHaveLength(2);
  });

  it('onKill and onDeath fire', () => {
    const lvl = level({ tiles: lane, costRegen: 0, initialCost: 0, waves: oneWave() });
    const killer = op({ id: 'k', blockCount: 1, atk: 1000, hp: 2000, talents: [{ name: 'k', description: '', effects: [{ type: 'onKill', effects: [{ type: 'gainCost', amount: 3 }] }] }] });
    const bomb = enemy({ id: 'e', hp: 100, talents: [{ name: 'b', description: '', effects: [{ type: 'onDeath', effects: [{ type: 'damage', amount: 700, atkRatio: 0, damageType: 'true', target: 'enemiesNearTarget', radius: 1.5 }] }] }] });
    const b = battle(lvl, [killer], [bomb]);
    const k = b.deploy('k', 1, 0, 'left')!;
    runFor(b, 1);
    expect(b.cost).toBe(3);
    expect(k.hp).toBe(1300);
  });

  it('onHurt reflects damage to the attacker', () => {
    const lvl = level({ tiles: lane, waves: oneWave() });
    const talents = [{ name: 'thorns', description: '', effects: [{ type: 'onHurt', effects: [{ type: 'damage', amount: 50, atkRatio: 0, damageType: 'true', target: 'target' }] }] }];
    const b = battle(lvl, [op({ id: 'd', blockCount: 1, atk: 0, talents })], [enemy({ id: 'e', hp: 1000, atk: 10, attackInterval: 1 })]);
    b.deploy('d', 1, 0, 'left');
    runFor(b, 2.5);
    expect(b.enemies[0].hp).toBeLessThan(1000);
    expect((1000 - b.enemies[0].hp) % 50).toBe(0);
  });

  it('periodic effects repeat and stop with the skill', () => {
    const lvl = level({ tiles: lane, costRegen: 0, initialCost: 0, waves: oneWave('e', 100) });
    const b = battle(lvl, [withSkill('v', [{ type: 'periodic', interval: 1, effects: [{ type: 'gainCost', amount: 1 }] }], {}, 3.5)], [enemy({ id: 'e' })]);
    const v = b.deploy('v', 1, 0, 'right')!;
    b.activateSkill(v.uid);
    runFor(b, 6);
    expect(b.cost).toBe(3);
  });

  it('auras buff allies in range and lapse when the source leaves', () => {
    const lvl = level({ tiles: ['S......G', '#^^^^^##'], waves: oneWave('e', 100) });
    const bard = op({ id: 'b', position: 'ranged', range: ['xOx'], talents: [{ name: 'a', description: '', effects: [{ type: 'aura', stat: 'atk', mode: 'pct', value: 0.5, target: 'alliesInRange' }] }] });
    const b = battle(lvl, [bard, op({ id: 'g', position: 'ranged', atk: 100 })], [enemy({ id: 'e' })]);
    const bu = b.deploy('b', 2, 1, 'right')!;
    const g = b.deploy('g', 3, 1, 'right')!;
    runFor(b, 0.5);
    expect(g.stats.get('atk')).toBe(150);
    b.retreat(bu.uid);
    runFor(b, 0.5);
    expect(g.stats.get('atk')).toBe(100);
  });

  it('displace pushes an enemy back along its path and releases the block', () => {
    const lvl = level({ tiles: lane, waves: oneWave() });
    const b = battle(lvl, [withSkill('p', [{ type: 'displace', distance: 2, target: 'enemiesInRange' }], { blockCount: 1, atk: 0, range: ['Ox'] })], [enemy({ id: 'e', speed: 1 })]);
    const p = b.deploy('p', 3, 0, 'left')!;
    runFor(b, 3);
    const e = b.enemies[0];
    expect(e.blockedBy).toBe(p);
    const x = e.x;
    b.activateSkill(p.uid);
    expect(e.blockedBy).toBeNull();
    expect(e.x).toBeCloseTo(x - 2);
  });

  it('taunt draws ranged enemy fire', () => {
    const lvl = level({ tiles: ['S......G', '#^^^^^##'], waves: oneWave() });
    const taunter = op({ id: 't', position: 'ranged', hp: 5000, talents: [{ name: 't', description: '', effects: [{ type: 'modifyStat', stat: 'taunt', mode: 'add', value: 5 }] }] });
    const b = battle(lvl, [op({ id: 'n', position: 'ranged', hp: 5000 }), taunter], [enemy({ id: 'e', hp: 1e6, speed: 0, range: 5, atk: 100 })]);
    const n = b.deploy('n', 1, 1, 'right')!;
    const t = b.deploy('t', 4, 1, 'right')!;
    runFor(b, 3);
    expect(n.hp).toBe(5000);
    expect(t.hp).toBeLessThan(5000);
  });
});

describe('squad', () => {
  it('uses the chosen skill for each squad member', () => {
    const lvl = level({ tiles: lane, costRegen: 0, initialCost: 10, waves: oneWave('e', 100) });
    const two = op({
      id: 'v',
      skills: [
        { name: 'a', spType: 'auto', trigger: 'manual', spCost: 1, initialSp: 1, duration: 0, description: '', strike: false, effects: [{ type: 'gainCost', amount: 1 }] },
        { name: 'b', spType: 'auto', trigger: 'manual', spCost: 1, initialSp: 1, duration: 0, description: '', strike: false, effects: [{ type: 'gainCost', amount: 5 }] },
      ],
    });
    const b = battle(lvl, [two], [enemy({ id: 'e' })], { squad: [{ id: 'v', skill: 1 }] });
    const u = b.deploy('v', 1, 0, 'right')!;
    expect(u.skill?.name).toBe('b');
    b.activateSkill(u.uid);
    expect(b.cost).toBe(15);
  });
});
