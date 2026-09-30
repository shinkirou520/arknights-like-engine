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

/**
 * Operator targeting: enemies it blocks come first, then whoever is closest to the goal.
 * Healers pick the injured ally with the lowest HP ratio.
 */
export function operatorTargets(op: OperatorUnit, enemies: EnemyUnit[], operators: OperatorUnit[]): Unit[] {
  const n = Math.max(1, Math.round(op.stats.get('targetCount')));
  if (op.attackType === 'heal') {
    return operators
      .filter((o) => o.alive && o.hp < o.maxHp - 1e-6 && op.inRange(o.x, o.y))
      .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp || a.uid - b.uid)
      .slice(0, n);
  }
  return enemiesInRangeOf(op, enemies)
    .sort((a, b) => {
      const ab = a.blockedBy === op ? 0 : 1;
      const bb = b.blockedBy === op ? 0 : 1;
      return ab - bb || a.remainingDistance() - b.remainingDistance() || a.uid - b.uid;
    })
    .slice(0, n);
}

/** Blocked enemies stop at the tile edge, so they always count as in range of their blocker. */
export function enemiesInRangeOf(op: OperatorUnit, enemies: EnemyUnit[], ignoreAir = false): EnemyUnit[] {
  return enemies.filter(
    (e) =>
      e.alive &&
      !e.untargetable &&
      (ignoreAir || !e.flying || op.def.canHitAir) &&
      (e.blockedBy === op || op.inRange(e.tileX, e.tileY)),
  );
}

/** Enemy targeting: its blocker, otherwise the most taunting, then nearest operator within its radius. */
export function enemyTarget(e: EnemyUnit, operators: OperatorUnit[]): OperatorUnit | null {
  if (e.blockedBy?.alive) return e.blockedBy;
  if (e.def.range <= 0) return null;
  let best: OperatorUnit | null = null;
  let bestTaunt = -Infinity;
  let bestD = Infinity;
  for (const o of operators) {
    if (!o.alive) continue;
    const d = Math.hypot(o.px - e.x, o.py - e.y);
    if (d > e.def.range + 1e-9) continue;
    const taunt = o.stats.get('taunt');
    if (taunt > bestTaunt || (taunt === bestTaunt && d < bestD)) {
      best = o;
      bestTaunt = taunt;
      bestD = d;
    }
  }
  return best;
}
