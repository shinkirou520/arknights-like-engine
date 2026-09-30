import { readFileSync } from 'node:fs';
import { Battle, type BattleOptions } from '../src/core/battle';
import type { PlanFile } from '../src/core/plan';
import { loadContentFromDir } from '../src/data/node';
import { EnemyDef, LevelDef, OperatorDef, type LevelInput } from '../src/data/schema';

export const content = loadContentFromDir('data').content;

export function level(input: Partial<LevelInput> & Pick<LevelInput, 'tiles'>): LevelDef {
  return LevelDef.parse({
    id: 't',
    name: 't',
    routes: [{ id: 'r', checkpoints: [{ x: 0, y: 0 }, { x: input.tiles[0].length - 1, y: 0 }] }],
    waves: [{ time: 0, enemy: 'dummy', route: 'r' }],
    initialCost: 99,
    ...input,
  });
}

export function op(partial: Partial<OperatorDef> & { id: string }): OperatorDef {
  return OperatorDef.parse({
    name: partial.id,
    class: 'guard',
    position: 'melee',
    cost: 0,
    hp: 1000,
    atk: 100,
    attackInterval: 1,
    range: ['O'],
    ...partial,
  });
}

export function enemy(partial: Partial<EnemyDef> & { id: string }): EnemyDef {
  return EnemyDef.parse({ name: partial.id, hp: 1000, atk: 0, speed: 1, ...partial });
}

export function battle(lvl: LevelDef, ops: OperatorDef[], enemies: EnemyDef[], opts?: BattleOptions): Battle {
  return new Battle(
    lvl,
    {
      operators: new Map(ops.map((o) => [o.id, o])),
      enemies: new Map(enemies.map((e) => [e.id, e])),
    },
    opts,
  );
}

export function runFor(b: Battle, seconds: number): void {
  const end = b.time + seconds;
  while (b.time < end - 1e-9 && b.status === 'running') b.tick();
}

export const plan = (id: string): PlanFile => JSON.parse(readFileSync(`scripts/plans/${id}.json`, 'utf8'));

/** A built-in operator without talents, so tests can assert exact numbers. */
export function builtin(id: string): OperatorDef {
  return { ...content.operators.get(id)!, talents: [] };
}
