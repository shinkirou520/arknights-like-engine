import { z } from 'zod';
import { Direction } from '../data/schema';
import type { Battle, SquadMember } from './battle';

const Time = z.number().min(0);
const Gate = z.strictObject({ x: z.number().int().min(0), y: z.number().int().min(0) });

/** One scripted command. Sandbox actions only work in sandbox levels' tools but replay anywhere. */
export const PlanStep = z.discriminatedUnion('action', [
  z.strictObject({ time: Time, action: z.literal('deploy'), operator: z.string(), x: z.number().int(), y: z.number().int(), dir: Direction }),
  z.strictObject({ time: Time, action: z.literal('retreat'), operator: z.string() }),
  z.strictObject({ time: Time, action: z.literal('skill'), operator: z.string() }),
  z.strictObject({ time: Time, action: z.literal('spawn'), enemy: z.string(), gate: Gate }),
  z.strictObject({ time: Time, action: z.literal('refillCost') }),
  z.strictObject({ time: Time, action: z.literal('resetCooldowns') }),
  z.strictObject({ time: Time, action: z.literal('clearEnemies') }),
]);
export type PlanStep = z.infer<typeof PlanStep>;

const Squad = z.array(z.strictObject({ id: z.string(), skill: z.number().int().min(0).max(2).optional() }));

/** Plan file: a bare step list, or a squad (with skill choices) plus steps. `level` is informational. */
export const PlanFile = z.union([
  z.array(PlanStep),
  z.strictObject({ level: z.string().optional(), squad: Squad.optional(), steps: z.array(PlanStep) }),
]);
export type PlanFile = PlanStep[] | { level?: string; squad?: SquadMember[]; steps: PlanStep[] };

export function normalizePlan(plan: PlanFile): { level?: string; squad?: SquadMember[]; steps: PlanStep[] } {
  return Array.isArray(plan) ? { steps: plan } : plan;
}

/**
 * Outcome of trying a step now: `done`, `wait` (not possible yet: cost, cooldown, SP — try again
 * next tick) or a reason it can never succeed.
 */
export type StepResult = { kind: 'done' } | { kind: 'wait' } | { kind: 'failed'; reason: string };

const DONE: StepResult = { kind: 'done' };
const WAIT: StepResult = { kind: 'wait' };

/** Execute one step against a battle. Shared by the CLI runner and the in-app simulator. */
export function executeStep(b: Battle, s: PlanStep): StepResult {
  switch (s.action) {
    case 'deploy': {
      const reason = b.canDeploy(s.operator, s.x, s.y);
      if (reason === null) {
        b.deploy(s.operator, s.x, s.y, s.dir);
        return DONE;
      }
      return reason === '费用不足' || reason === '再部署冷却中' ? WAIT : { kind: 'failed', reason };
    }
    case 'retreat': {
      const unit = b.slots.find((sl) => sl.def.id === s.operator)?.unit;
      if (unit) b.retreat(unit.uid);
      return DONE;
    }
    case 'skill': {
      // Manual skills wait until SP is ready (and until the operator is on the field).
      const unit = b.slots.find((sl) => sl.def.id === s.operator)?.unit;
      return unit && b.activateSkill(unit.uid) ? DONE : WAIT;
    }
    case 'spawn':
      return b.spawnAt(s.enemy, s.gate) ? DONE : { kind: 'failed', reason: `无法在 (${s.gate.x},${s.gate.y}) 生成 ${s.enemy}` };
    case 'refillCost':
      b.refillCost();
      return DONE;
    case 'resetCooldowns':
      b.resetCooldowns();
      return DONE;
    case 'clearEnemies':
      b.clearEnemies();
      return DONE;
  }
}

/** Short Chinese label for logs and the timeline. */
export function describeStep(s: PlanStep, name: (id: string) => string = (id) => id): string {
  switch (s.action) {
    case 'deploy':
      return `部署 ${name(s.operator)} @(${s.x},${s.y}) ${{ right: '→', down: '↓', left: '←', up: '↑' }[s.dir]}`;
    case 'retreat':
      return `撤退 ${name(s.operator)}`;
    case 'skill':
      return `${name(s.operator)} 开启技能`;
    case 'spawn':
      return `生成 ${s.enemy} @(${s.gate.x},${s.gate.y})`;
    case 'refillCost':
      return '补满费用';
    case 'resetCooldowns':
      return '清除冷却';
    case 'clearEnemies':
      return '清场';
  }
}

/**
 * Returns a per-tick hook that issues each step once its time has come.
 * A deploy that is not yet possible (cost, cooldown) keeps retrying, so plans stay short.
 */
export function planRunner(steps: PlanStep[], log?: (msg: string) => void): (b: Battle) => void {
  const pending = [...steps].sort((a, b) => a.time - b.time);
  return (b) => {
    while (pending.length && pending[0].time <= b.time + 1e-9) {
      const s = pending[0];
      const r = executeStep(b, s);
      if (r.kind === 'wait') break;
      if (r.kind === 'failed') log?.(`${b.time.toFixed(1)}s ${describeStep(s)} 失败：${r.reason}`);
      else if (s.action === 'deploy' || s.action === 'skill') log?.(`${b.time.toFixed(1)}s ${describeStep(s)}`);
      pending.shift();
    }
  };
}
