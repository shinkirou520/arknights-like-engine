import { describe, expect, it } from 'vitest';
import { registerEffect } from '../src/core/effects';
import { detectKind, loadContent } from '../src/data/registry';
import { z } from 'zod';
import { battle, content, enemy, level, op, runFor } from './helpers';

const baseLevel = {
  id: 'x',
  name: 'x',
  tiles: ['S..G'],
  routes: [{ id: 'r', checkpoints: [{ x: 0, y: 0 }, { x: 3, y: 0 }] }],
  waves: [{ time: 0, enemy: 'soldier', route: 'r' }],
};

describe('content loading', () => {
  it('loads every built-in file without issues', () => {
    expect(content.operators.size).toBeGreaterThanOrEqual(6);
    expect(content.enemies.size).toBeGreaterThanOrEqual(4);
    expect([...content.levels.keys()]).toEqual(expect.arrayContaining(['1-1', '1-2']));
  });

  it('detects kinds from shape', () => {
    expect(detectKind(baseLevel)).toBe('level');
    expect(detectKind({ operators: [] })).toBe('pack');
    expect(detectKind({ id: 'a', class: 'guard' })).toBe('operator');
    expect(detectKind({ id: 'a', speed: 1 })).toBe('enemy');
  });

  it('reports schema errors with field paths', () => {
    const { issues } = loadContent([{ source: 'bad.json', kind: 'enemy', data: { id: 'e', name: 'e', hp: -1, atk: 1, speed: 1 } }]);
    expect(issues[0].source).toBe('bad.json');
    expect(issues[0].messages[0]).toMatch(/^hp:/);
  });

  it('rejects unknown effect types and bad effect params', () => {
    const { issues } = loadContent([
      {
        source: 'op.json',
        kind: 'operator',
        data: {
          id: 'o', name: 'o', class: 'guard', position: 'melee', cost: 1, hp: 1, atk: 1, attackInterval: 1, range: ['O'],
          skills: [{ name: 's', spCost: 1, effects: [{ type: 'explode' }, { type: 'gainCost' }] }],
        },
      },
    ]);
    expect(issues[0].messages.join('\n')).toMatch(/unknown effect "explode"/);
  });

  it('rejects levels with unknown references, unreachable routes and bad tiles', () => {
    const { issues, content: c } = loadContent([
      ...[...content.enemies.values()].map((e) => ({ source: e.id, kind: 'enemy' as const, data: e })),
      { source: 'a.json', data: { ...baseLevel, id: 'a', waves: [{ time: 0, enemy: 'ghost', route: 'nope' }] } },
      { source: 'b.json', data: { ...baseLevel, id: 'b', tiles: ['S#.G'] } },
      { source: 'c.json', data: { ...baseLevel, id: 'c', tiles: ['S.?G'] } },
      { source: 'd.json', data: { ...baseLevel, id: 'd' } },
    ]);
    const bySource = Object.fromEntries(issues.map((i) => [i.source, i.messages.join('\n')]));
    expect(bySource['a.json']).toMatch(/未知敌人 "ghost"/);
    expect(bySource['a.json']).toMatch(/未知路线 "nope"/);
    expect(bySource['b.json']).toMatch(/没有可通行路径/);
    expect(bySource['c.json']).toMatch(/unknown tile "\?"/);
    expect([...c.levels.keys()]).toEqual(['d']);
  });

  it('packs can bundle several kinds, later ids override earlier ones', () => {
    const { content: c, issues } = loadContent([
      { source: 'e1', data: { id: 'e', name: 'first', hp: 1, atk: 1, speed: 1 } },
      { source: 'pack', data: { enemies: [{ id: 'e', name: 'second', hp: 1, atk: 1, speed: 1 }] } },
    ]);
    expect(issues).toEqual([]);
    expect(c.enemies.get('e')!.name).toBe('second');
  });
});

describe('custom effects', () => {
  it('registered effects are usable from skill JSON', () => {
    registerEffect('setHp', {
      schema: z.object({ type: z.literal('setHp'), hp: z.number() }),
      apply(ctx, p) {
        ctx.caster.hp = p.hp;
      },
    });
    const lvl = level({ tiles: ['S...G'], waves: [{ time: 50, enemy: 'e', route: 'r' }] });
    const b = battle(
      lvl,
      [op({ id: 'o', skills: [{ name: 's', spType: 'auto', trigger: 'manual', spCost: 1, initialSp: 1, duration: 0, description: '', strike: false, effects: [{ type: 'setHp', hp: 1 }] }] })],
      [enemy({ id: 'e' })],
    );
    const u = b.deploy('o', 1, 0, 'right')!;
    expect(b.activateSkill(u.uid)).toBe(true);
    expect(u.hp).toBe(1);
    runFor(b, 0.1);
  });
});
