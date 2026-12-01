import type { DamageType } from '../data/schema';
import type { EnemyUnit, OperatorUnit, Unit } from './units';

/** Minimum damage is 5% of ATK, as in the original game. */
export const MIN_DAMAGE_RATIO = 0.05;

export function computeDamage(atk: number, kind: DamageType, def: number, res: number): number {
  switch (kind) {
    case 'physical':
      return Math.max(atk - Math.max(0, def), atk * MIN_DAMAGE_RATIO);
    case 'arts':
      return Math.max(atk * (1 - Math.min(100, Math.max(0, res)) / 100), atk * MIN_DAMAGE_RATIO);
    case 'true':
      return atk;
  }
}

/** Damage after the target's DEF/RES and damage-taken multiplier (before shields). */
export function damageAgainst(atk: number, kind: DamageType, target: Unit): number {
  const base = computeDamage(atk, kind, target.stats.get('def'), target.stats.get('res'));
  return base * Math.max(0, target.stats.get('damageTaken'));
}

/** Heal priority: lowest HP ratio first, then oldest unit. */
const healOrder = (a: OperatorUnit, b: OperatorUnit) => a.hp / a.maxHp - b.hp / b.maxHp || a.uid - b.uid;

/** Attack priority for `op`: enemies it blocks, then closest to the goal, then oldest. */
function attackOrder(op: OperatorUnit, a: EnemyUnit, b: EnemyUnit): number {
  const ab = a.blockedBy === op ? 0 : 1;
  const bb = b.blockedBy === op ? 0 : 1;
  return ab - bb || a.remainingDistance() - b.remainingDistance() || a.uid - b.uid;
}

const canHeal = (op: OperatorUnit, o: OperatorUnit) => o.alive && o.hp < o.maxHp - 1e-6 && op.inRange(o.x, o.y);

/** Blocked enemies stop at the tile edge, so they always count as in range of their blocker. */
function canHit(op: OperatorUnit, e: EnemyUnit, ignoreAir: boolean): boolean {
  return e.alive && !e.untargetable && (ignoreAir || !e.flying || op.def.canHitAir) && (e.blockedBy === op || op.inRange(e.tileX, e.tileY));
}

/**
 * Operator targeting: enemies it blocks come first, then whoever is closest to the goal.
 * Healers pick the injured ally with the lowest HP ratio.
 * Runs for every idle operator every tick, so the common single-target case is a linear scan
 * (same order as the sort, which is total thanks to the uid tie-break).
 */
export function operatorTargets(op: OperatorUnit, enemies: EnemyUnit[], operators: OperatorUnit[]): Unit[] {
  const n = Math.max(1, Math.round(op.stats.get('targetCount')));
  if (op.attackType === 'heal') {
    if (n === 1) {
      let best: OperatorUnit | undefined;
      for (const o of operators) if (canHeal(op, o) && (!best || healOrder(o, best) < 0)) best = o;
      return best ? [best] : [];
    }
    return operators.filter((o) => canHeal(op, o)).sort(healOrder).slice(0, n);
  }
  if (n === 1) {
    let best: EnemyUnit | undefined;
    for (const e of enemies) if (canHit(op, e, false) && (!best || attackOrder(op, e, best) < 0)) best = e;
    return best ? [best] : [];
  }
  return enemiesInRangeOf(op, enemies)
    .sort((a, b) => attackOrder(op, a, b))
    .slice(0, n);
}

/** Whether `op` has anything to attack or heal right now (cheap check for auto skills). */
export function hasOperatorTarget(op: OperatorUnit, enemies: EnemyUnit[], operators: OperatorUnit[]): boolean {
  if (op.attackType === 'heal') {
    for (const o of operators) if (canHeal(op, o)) return true;
    return false;
  }
  for (const e of enemies) if (canHit(op, e, false)) return true;
  return false;
}

export function enemiesInRangeOf(op: OperatorUnit, enemies: EnemyUnit[], ignoreAir = false): EnemyUnit[] {
  const out: EnemyUnit[] = [];
  for (const e of enemies) if (canHit(op, e, ignoreAir)) out.push(e);
  return out;
}

/** Enemy targeting: its blocker, otherwise the most taunting, then nearest operator within its radius. */
export function enemyTarget(e: EnemyUnit, operators: OperatorUnit[]): OperatorUnit | null {
  if (e.blockedBy?.alive) return e.blockedBy;
  if (e.def.range <= 0) return null;
  const reach = e.def.range + 1e-9;
  const reach2 = reach * reach;
  let best: OperatorUnit | null = null;
  let bestTaunt = -Infinity;
  let bestD = Infinity;
  for (const o of operators) {
    if (!o.alive) continue;
    const dx = o.px - e.x;
    const dy = o.py - e.y;
    const d = dx * dx + dy * dy;
    if (d > reach2) continue;
    const taunt = o.stats.get('taunt');
    if (taunt > bestTaunt || (taunt === bestTaunt && d < bestD)) {
      best = o;
      bestTaunt = taunt;
      bestD = d;
    }
  }
  return best;
}
