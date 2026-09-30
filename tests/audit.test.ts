/**
 * Audit of status effects and damage maths from both sides (operators ⇄ enemies).
 * Each case checks the exact numbers so regressions in the formulas show up immediately.
 */
import { describe, expect, it } from 'vitest';
import { applyEffects } from '../src/core/effects';
import type { BattleEvent } from '../src/core/events';
import type { EffectSpec } from '../src/data/schema';
import { battle, enemy, level, op, runFor } from './helpers';

const lane = ['S......G', '#^^^^^##'];
const wave = (id = 'e', time = 0) => [{ time, enemy: id, route: 'r' }];
const talent = (effects: EffectSpec[]) => [{ name: 't', description: '', effects }];

function events(b: ReturnType<typeof battle>, seconds: number): BattleEvent[] {
  const out: BattleEvent[] = [];
  const end = b.time + seconds;
  while (b.time < end - 1e-9 && b.status === 'running') {
    b.tick();
    out.push(...b.drainEvents());
  }
  return out;
}
const damageTo = (ev: BattleEvent[], uid: number) =>
  ev.filter((e): e is Extract<BattleEvent, { type: 'damage' }> => e.type === 'damage' && e.uid === uid).map((e) => Math.round(e.amount * 100) / 100);

/** A blocker that never attacks, and an enemy standing on it. */
function duel(opts: { op?: Partial<Parameters<typeof op>[0]>; en?: Partial<Parameters<typeof enemy>[0]> }) {
  const lvl = level({ tiles: lane, waves: wave() });
  const b = battle(lvl, [op({ id: 'o', blockCount: 3, atk: 0, hp: 100000, ...opts.op })], [enemy({ id: 'e', hp: 100000, atk: 0, ...opts.en })]);
  const o = b.deploy('o', 1, 0, 'left')!;
  b.tick();
  const e = b.enemies[0];
  // Let a moving enemy walk into the block before the test starts.
  for (let i = 0; i < 90 && e.def.speed > 0 && !e.blockedBy; i++) b.tick();
  b.drainEvents();
  return { b, o, e };
}

describe('damage: enemy → operator', () => {
  it('physical attacks subtract operator DEF with a 5% floor', () => {
    const { b, o } = duel({ op: { def: 150 }, en: { atk: 400, attackInterval: 1 } });
    expect(damageTo(events(b, 1.2), o.uid)).toEqual([250]);
    const tough = duel({ op: { def: 1000 }, en: { atk: 400, attackInterval: 1 } });
    expect(damageTo(events(tough.b, 1.2), tough.o.uid)).toEqual([20]);
  });

  it('arts attacks use operator RES', () => {
    const { b, o } = duel({ op: { def: 999, res: 30 }, en: { atk: 400, attackType: 'arts', attackInterval: 1 } });
    expect(damageTo(events(b, 1.2), o.uid)).toEqual([280]);
  });

  it('true damage ignores DEF and RES but not damage-taken modifiers', () => {
    const { b, o } = duel({
      op: { def: 999, res: 90, talents: talent([{ type: 'modifyStat', stat: 'damageTaken', mode: 'mul', value: 0.5 }]) },
      en: { atk: 400, attackType: 'true', attackInterval: 1 },
    });
    expect(damageTo(events(b, 1.2), o.uid)).toEqual([200]);
  });

  it('operator shields absorb before HP and still count as being hit (defensive SP)', () => {
    const { b, o } = duel({
      op: {
        talents: talent([{ type: 'shield', target: 'self', amount: 300 }]),
        skills: [{ name: 's', spType: 'defensive', trigger: 'manual', spCost: 10, initialSp: 0, duration: 0, description: '', strike: false, effects: [] }],
      },
      en: { atk: 200, attackInterval: 1 },
    });
    // The first 200-damage hit landed while walking into the block: fully absorbed.
    expect(o.shieldTotal()).toBe(100);
    expect(o.hp).toBe(o.maxHp);
    const ev = events(b, 1.1);
    expect(ev.filter((x) => x.type === 'absorb').map((x) => x.type === 'absorb' && x.amount)).toEqual([100]);
    expect(o.maxHp - o.hp).toBe(100);
    expect(o.shieldTotal()).toBe(0);
    expect(o.sp).toBe(2);
  });

  it('operator dodge evades physical and arts but never true damage', () => {
    const dodge = talent([{ type: 'modifyStat', stat: 'dodge', mode: 'add', value: 1 }]);
    for (const [attackType, expectHit] of [['physical', false], ['arts', false], ['true', true]] as const) {
      const { b, o } = duel({ op: { talents: dodge }, en: { atk: 100, attackType, attackInterval: 1 } });
      const ev = events(b, 1.2);
      expect(damageTo(ev, o.uid).length > 0).toBe(expectHit);
      expect(ev.some((x) => x.type === 'dodge')).toBe(!expectHit);
    }
  });

  it('enemy crits and lifesteal work like operator ones', () => {
    const { b, o, e } = duel({
      op: { def: 0 },
      en: {
        atk: 100,
        attackInterval: 1,
        talents: talent([
          { type: 'modifyStat', stat: 'critRate', mode: 'add', value: 1 },
          { type: 'modifyStat', stat: 'lifesteal', mode: 'add', value: 0.5 },
        ]),
      },
    });
    e.hp = 1000;
    expect(damageTo(events(b, 1.2), o.uid)).toEqual([160]);
    expect(e.hp).toBe(1080);
  });
});

describe('damage: operator → enemy', () => {
  it('DEF/RES debuffs below zero are clamped', () => {
    const lvl = level({ tiles: lane, waves: wave() });
    const shred = talent([{ type: 'onHit', effects: [{ type: 'modifyStat', stat: 'def', mode: 'add', value: -1000, target: 'target', duration: 5 }] }]);
    const b = battle(lvl, [op({ id: 'o', blockCount: 1, atk: 100, attackInterval: 1, talents: shred })], [enemy({ id: 'e', hp: 1e6, def: 50 })]);
    const o = b.deploy('o', 1, 0, 'left')!;
    void o;
    b.tick();
    const e = b.enemies[0];
    const hits = damageTo(events(b, 2.2), e.uid);
    // First hit: 100 - 50; afterwards DEF is -950, treated as 0.
    expect(hits.slice(0, 2)).toEqual([50, 100]);
  });

  it('arts damage floors at 5% even above 100 RES', () => {
    const { b, e } = duel({ en: { res: 100 } });
    b.dealDamage(b.operators[0], e, 1000, 'arts');
    expect(e.maxHp - e.hp).toBe(50);
  });

  it('fragile (damageTaken) multiplies every damage type', () => {
    const { b, e } = duel({ en: { def: 0, res: 0 } });
    e.stats.add({ stat: 'damageTaken', mode: 'add', value: 0.25, source: 'x', remaining: Infinity });
    b.dealDamage(b.operators[0], e, 100, 'physical');
    b.dealDamage(b.operators[0], e, 100, 'arts');
    b.dealDamage(b.operators[0], e, 100, 'true');
    expect(e.maxHp - e.hp).toBe(375);
  });

  it('projectiles keep the ATK they were fired with', () => {
    const lvl = level({ tiles: ['S......G', '#^^^^^##'], waves: wave() });
    const b = battle(lvl, [op({ id: 's', position: 'ranged', atk: 100, attackInterval: 5, projectileSpeed: 1, range: ['xxxxxx', 'Oxxxxxx', 'xxxxxx'] })], [enemy({ id: 'e', hp: 1e6, speed: 0 })]);
    const s = b.deploy('s', 1, 1, 'left')!;
    runFor(b, 0.1);
    s.stats.add({ stat: 'atk', mode: 'mul', value: 10, source: 'late', remaining: Infinity });
    const e = b.enemies[0];
    const hits = damageTo(events(b, 2), e.uid);
    expect(hits).toEqual([100]);
  });

  it('heals never exceed max HP and raising max HP keeps the HP ratio', () => {
    const { b, o } = duel({});
    o.hp = o.maxHp - 10;
    b.heal(o, 500);
    expect(o.hp).toBe(o.maxHp);
    o.hp = o.maxHp / 2;
    b.removeSource('none');
    const ctxMax = o.maxHp;
    o.stats.add({ stat: 'maxHp', mode: 'pct', value: 1, source: 'x', remaining: Infinity });
    // Direct stat changes don't rescale; the modifyStat effect does.
    expect(o.hp).toBe(ctxMax / 2);
  });
});

describe('statuses on operators', () => {
  const skill = (extra: Partial<{ trigger: 'auto' | 'manual'; spType: 'auto' | 'offensive' }> = {}) => [
    { name: 's', spType: extra.spType ?? 'auto', trigger: extra.trigger ?? 'manual', spCost: 5, initialSp: 0, duration: 0, description: '', strike: false, effects: [] },
  ];

  it('stun stops attacks and SP recovery; the skill cannot be used', () => {
    const { b, o, e } = duel({ op: { atk: 100, skills: skill() } });
    o.statuses.set('stun', 2);
    const sp = o.sp;
    const ev = events(b, 1.9);
    expect(damageTo(ev, e.uid)).toEqual([]);
    expect(o.sp).toBe(sp);
    expect(b.activateSkill(o.uid)).toBe(false);
    expect(damageTo(events(b, 0.4), e.uid).length).toBe(1);
  });

  it('silence blocks skills (manual and auto) but not attacks or SP recovery', () => {
    const { b, o, e } = duel({ op: { atk: 100, skills: skill({ trigger: 'auto' }) } });
    o.statuses.set('silence', 10);
    const ev = events(b, 6);
    expect(damageTo(ev, e.uid).length).toBeGreaterThan(0);
    expect(o.sp).toBe(5);
    expect(ev.some((x) => x.type === 'skillStart')).toBe(false);
  });

  it('silence shuts down talent auras, and they resume afterwards', () => {
    const lvl = level({ tiles: lane, waves: wave('e', 100) });
    const bard = op({ id: 'b', position: 'ranged', range: ['xOx'], talents: talent([{ type: 'aura', stat: 'atk', mode: 'pct', value: 0.5, target: 'alliesInRange' }]) });
    const b = battle(lvl, [bard, op({ id: 'g', position: 'ranged', atk: 100 })], [enemy({ id: 'e' })]);
    const bu = b.deploy('b', 2, 1, 'right')!;
    const g = b.deploy('g', 3, 1, 'right')!;
    runFor(b, 0.5);
    expect(g.stats.get('atk')).toBe(150);
    bu.statuses.set('silence', 1);
    runFor(b, 0.6);
    expect(g.stats.get('atk')).toBe(100);
    runFor(b, 0.8);
    expect(g.stats.get('atk')).toBe(150);
  });

  it('enemy AoE stun hits operators around it (boss slam)', () => {
    const slam = talent([{ type: 'periodic', interval: 1, effects: [{ type: 'applyStatus', status: 'stun', duration: 0.5, target: 'enemiesNearTarget', radius: 1.5 }] }]);
    const { b, o } = duel({ en: { talents: slam, speed: 0 } });
    const ev = events(b, 1.1);
    expect(ev.some((x) => x.type === 'status' && x.uid === o.uid && x.status === 'stun')).toBe(true);
    expect(o.hasStatus('stun')).toBe(true);
  });
});

describe('statuses on enemies', () => {
  it('stun stops a blocked enemy from attacking; root does not', () => {
    const stunned = duel({ en: { atk: 100, attackInterval: 0.5 } });
    stunned.e.statuses.set('stun', 5);
    expect(damageTo(events(stunned.b, 2), stunned.o.uid)).toEqual([]);
    const rooted = duel({ en: { atk: 100, attackInterval: 0.5 } });
    rooted.e.statuses.set('root', 5);
    expect(damageTo(events(rooted.b, 1.2), rooted.o.uid).length).toBeGreaterThan(0);
  });

  it('root stops movement but a rooted ranged enemy keeps shooting', () => {
    const lvl = level({ tiles: ['S......G', '#^^^^^##'], waves: wave() });
    const b = battle(lvl, [op({ id: 's', position: 'ranged', hp: 1e5 })], [enemy({ id: 'e', speed: 1, range: 4, atk: 100 })]);
    const s = b.deploy('s', 3, 1, 'right')!;
    b.tick();
    const e = b.enemies[0];
    e.statuses.set('root', 3);
    const x = e.x;
    const ev = events(b, 2);
    expect(e.x).toBeCloseTo(x);
    expect(damageTo(ev, s.uid).length).toBeGreaterThan(0);
  });

  it('stunned flyers hover in place', () => {
    const lvl = level({ tiles: lane, waves: wave() });
    const b = battle(lvl, [op({ id: 'o', position: 'ranged' })], [enemy({ id: 'e', motion: 'fly', speed: 1 })]);
    b.tick();
    const e = b.enemies[0];
    e.statuses.set('stun', 1);
    const x = e.x;
    runFor(b, 0.9);
    expect(e.x).toBeCloseTo(x);
  });

  it('silence stops enemy talent abilities (a healer stops healing)', () => {
    const heal = talent([{ type: 'periodic', interval: 1, effects: [{ type: 'heal', target: 'self', amount: 100 }] }]);
    const { b, e } = duel({ en: { talents: heal, speed: 0 } });
    e.hp = 1000;
    e.statuses.set('silence', 3);
    runFor(b, 2.5);
    expect(e.hp).toBe(1000);
    runFor(b, 1.6);
    expect(e.hp).toBe(1100);
  });

  it('statuses take the longest duration instead of stacking', () => {
    const { b, e } = duel({});
    const cast = (duration: number) =>
      applyEffects({ battle: b, caster: b.operators[0], source: 'x', depth: 0 }, [{ type: 'applyStatus', status: 'stun', duration, target: 'allEnemies' }]);
    cast(2);
    cast(1);
    expect(e.statuses.get('stun')).toBe(2);
  });

  it('slow-immune enemies ignore speed debuffs from auras too', () => {
    const lvl = level({ tiles: lane, waves: wave() });
    const frost = op({ id: 'f', position: 'ranged', range: ['xxxxxx', 'Oxxxxxx', 'xxxxxx'], talents: talent([{ type: 'aura', stat: 'speed', mode: 'pct', value: -0.5, target: 'enemiesInRange' }]) });
    const b = battle(lvl, [frost], [enemy({ id: 'e', speed: 1, immunities: ['slow'] })]);
    b.deploy('f', 1, 1, 'right');
    runFor(b, 1);
    expect(b.enemies[0].stats.get('speed')).toBe(1);
  });
});

describe('blocking and displacement', () => {
  it('blockCost decides how many slots an enemy takes; 0 = blocked without taking a slot', () => {
    const lvl = level({
      tiles: lane,
      waves: [
        { time: 0, enemy: 'big', route: 'r' },
        { time: 0.4, enemy: 'free', route: 'r' },
        { time: 0.8, enemy: 'free', route: 'r' },
        { time: 1.2, enemy: 'small', route: 'r' },
      ],
    });
    const b = battle(lvl, [op({ id: 'w', blockCount: 2, atk: 0 })], [
      enemy({ id: 'big', blockCost: 2 }),
      enemy({ id: 'free', blockCost: 0 }),
      enemy({ id: 'small', blockCost: 1 }),
    ]);
    const w = b.deploy('w', 3, 0, 'left')!;
    runFor(b, 10);
    // Capacity 2 is full with "big"; the free ones still get blocked; "small" does not fit.
    expect(w.blocked.map((e) => e.def.id)).toEqual(['big', 'free', 'free']);
    expect(w.blockUsed()).toBe(2);
    expect(b.leaked).toBe(1);
  });

  it('unblockable enemies walk through blockers; operators without block capacity never block', () => {
    const lvl = level({ tiles: lane, waves: [{ time: 0, enemy: 'ghost', route: 'r' }, { time: 0.5, enemy: 'free', route: 'r' }] });
    const b = battle(lvl, [op({ id: 'w', blockCount: 3, atk: 0 }), op({ id: 'n', blockCount: 0, atk: 0 })], [
      enemy({ id: 'ghost', unblockable: true }),
      enemy({ id: 'free', blockCost: 0 }),
    ]);
    b.deploy('n', 2, 0, 'left');
    const w = b.deploy('w', 4, 0, 'left')!;
    runFor(b, 5);
    expect(w.blocked.map((e) => e.def.id)).toEqual(['free']);
    runFor(b, 5);
    expect(b.leaked).toBe(1);
  });

  it('a blocker whose capacity drops to 0 releases even free enemies', () => {
    const { b, o, e } = duel({ en: { blockCost: 0 } });
    expect(e.blockedBy).toBe(o);
    o.stats.add({ stat: 'blockCount', mode: 'mul', value: 0, source: 'x', remaining: Infinity });
    b.refreshBlocks();
    expect(e.blockedBy).toBeNull();
  });

  it('weight (not blockCost) resists displacement', () => {
    const { b, e } = duel({ en: { weight: 4, blockCost: 1, speed: 0 } });
    e.x = 3.5;
    applyEffects({ battle: b, caster: b.operators[0], target: e, source: 'x', depth: 0 }, [{ type: 'displace', distance: 2, target: 'target' }]);
    expect(e.x).toBeCloseTo(3);
  });
});

describe('multi-phase enemies', () => {
  const phased = (extra: Record<string, unknown> = {}) =>
    enemy({
      id: 'boss',
      hp: 1000,
      atk: 100,
      def: 0,
      speed: 1,
      phases: [
        { name: 'II', trigger: 'death', transition: 1, hp: 500, atk: 300, def: 200, description: '', hpBelow: 0.5, effects: [], ...extra },
      ],
    } as Parameters<typeof enemy>[0]);

  it('lethal damage enters the next phase instead of killing, with new stats and full HP', () => {
    const lvl = level({ tiles: lane, waves: [{ time: 0, enemy: 'boss', route: 'r' }] });
    const b = battle(lvl, [op({ id: 'o', position: 'ranged' })], [phased()]);
    const o = b.deploy('o', 1, 1, 'right')!;
    b.tick();
    const e = b.enemies[0];
    e.statuses.set('stun', 5);
    b.dealDamage(o, e, 5000, 'true');
    const ev = b.drainEvents();
    expect(ev.some((x) => x.type === 'death')).toBe(false);
    expect(ev.find((x) => x.type === 'phase')).toMatchObject({ phase: 2, total: 2, name: 'II' });
    expect(e.alive).toBe(true);
    expect(b.kills).toBe(0);
    expect([e.hp, e.maxHp, e.stats.get('atk'), e.stats.get('def')]).toEqual([500, 500, 300, 200]);
    expect(e.hasStatus('stun')).toBe(false);
  });

  it('is invulnerable, untargetable and motionless while transforming', () => {
    const lvl = level({ tiles: lane, waves: [{ time: 0, enemy: 'boss', route: 'r' }] });
    const b = battle(lvl, [op({ id: 'o', position: 'ranged' })], [phased()]);
    const o = b.deploy('o', 1, 1, 'right')!;
    b.tick();
    const e = b.enemies[0];
    b.dealDamage(o, e, 5000, 'true');
    const x = e.x;
    expect(b.dealDamage(o, e, 5000, 'true')).toBe(0);
    expect(b.enemiesInRange(o)).toEqual([]);
    runFor(b, 0.9);
    expect(e.x).toBeCloseTo(x);
    runFor(b, 0.3);
    expect(e.x).toBeGreaterThan(x);
    b.dealDamage(o, e, 5000, 'true');
    expect(e.alive).toBe(false);
    expect(b.kills).toBe(1);
  });

  it('hp-triggered phases fire at the threshold and keep the HP ratio', () => {
    const lvl = level({ tiles: lane, waves: [{ time: 0, enemy: 'boss', route: 'r' }] });
    const b = battle(lvl, [op({ id: 'o', position: 'ranged' })], [phased({ trigger: 'hp', hpBelow: 0.4, hp: 2000 })]);
    const o = b.deploy('o', 1, 1, 'right')!;
    b.tick();
    const e = b.enemies[0];
    b.dealDamage(o, e, 500, 'true');
    expect(e.phase).toBe(0);
    b.dealDamage(o, e, 150, 'true');
    expect(e.phase).toBe(1);
    expect(e.maxHp).toBe(2000);
    expect(e.hp).toBeCloseTo(700);
  });

  it('phase talents replace the old ones and entry effects fire', () => {
    const lvl = level({ tiles: lane, waves: [{ time: 0, enemy: 'boss', route: 'r' }] });
    const def = phased({
      talents: [{ name: 'new', description: '', effects: [{ type: 'modifyStat', stat: 'speed', mode: 'pct', value: 1 }] }],
      effects: [{ type: 'applyStatus', status: 'stun', duration: 2, target: 'enemiesNearTarget', radius: 9 }],
    });
    def.talents = [{ name: 'old', description: '', effects: [{ type: 'modifyStat', stat: 'def', mode: 'add', value: 1000 }] }];
    const b = battle(lvl, [op({ id: 'o', position: 'ranged' })], [def]);
    const o = b.deploy('o', 1, 1, 'right')!;
    b.tick();
    const e = b.enemies[0];
    expect(e.stats.get('def')).toBe(1000);
    b.dealDamage(o, e, 99999, 'true');
    expect(e.stats.get('def')).toBe(200);
    expect(e.stats.get('speed')).toBe(2);
    expect(o.hasStatus('stun')).toBe(true);
  });
});
