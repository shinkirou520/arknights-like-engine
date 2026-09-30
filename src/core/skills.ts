import type { Battle } from './battle';
import { operatorTargets } from './combat';
import { applyEffects } from './effects';
import type { OperatorUnit } from './units';

export const skillSource = (op: OperatorUnit) => `skill:${op.uid}`;
export const strikeSource = (op: OperatorUnit) => `strike:${op.uid}`;

/** SP recovery, auto-activation and duration countdown. */
export function tickSkill(b: Battle, op: OperatorUnit, dt: number): void {
  const skill = op.skill;
  if (!skill) return;
  if (op.skillActive) {
    op.skillRemaining -= dt;
    if (op.skillRemaining <= 1e-9) endSkill(b, op);
    return;
  }
  if (skill.spType === 'auto' && !op.hasStatus('stun')) {
    op.sp = Math.min(skill.spCost, op.sp + op.stats.get('spRegen') * dt);
  }
  if (skill.trigger === 'auto' && !skill.strike && op.skillReady && !op.hasStatus('silence') && !op.hasStatus('stun')) {
    if (operatorTargets(op, b.enemies, b.operators).length > 0) activateSkill(b, op);
  }
}

/** Activate a non-strike skill. Returns false if it is not ready. */
export function activateSkill(b: Battle, op: OperatorUnit): boolean {
  const skill = op.skill;
  if (!skill || skill.strike || !op.skillReady || !op.alive) return false;
  if (op.hasStatus('silence') || op.hasStatus('stun')) return false;
  op.sp = 0;
  b.emit({ type: 'skillStart', uid: op.uid, skill: skill.name, x: op.px, y: op.py });
  if (skill.duration > 0) {
    op.skillActive = true;
    op.skillRemaining = skill.duration;
    op.skillDuration = skill.duration;
  }
  applyEffects({ battle: b, caster: op, source: skillSource(op), depth: 0 }, skill.effects);
  if (skill.duration <= 0) b.removeSource(skillSource(op));
  return true;
}

export function endSkill(b: Battle, op: OperatorUnit): void {
  const skill = op.skill;
  if (!skill || !op.skillActive) return;
  op.skillActive = false;
  op.skillRemaining = 0;
  b.removeSource(skillSource(op));
  b.emit({ type: 'skillEnd', uid: op.uid, skill: skill.name });
}
