import type { Direction } from '../data/schema';
import type { Battle, SquadMember } from './battle';

/** Scripted commands for headless runs and tests. */
export type PlanStep =
  | { time: number; action: 'deploy'; operator: string; x: number; y: number; dir: Direction }
  | { time: number; action: 'retreat'; operator: string }
  | { time: number; action: 'skill'; operator: string };

/** Plan file: a bare step list, or a squad (with skill choices) plus steps. */
export type PlanFile = PlanStep[] | { squad?: SquadMember[]; steps: PlanStep[] };

export function normalizePlan(plan: PlanFile): { squad?: SquadMember[]; steps: PlanStep[] } {
  return Array.isArray(plan) ? { steps: plan } : plan;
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
      const slot = b.slots.find((sl) => sl.def.id === s.operator);
      let done = true;
      if (s.action === 'deploy') {
        const reason = b.canDeploy(s.operator, s.x, s.y);
        if (reason === null) {
          b.deploy(s.operator, s.x, s.y, s.dir);
          log?.(`${b.time.toFixed(1)}s 部署 ${s.operator} @(${s.x},${s.y}) ${s.dir}`);
        } else if (reason === '费用不足' || reason === '再部署冷却中') done = false;
        else log?.(`${b.time.toFixed(1)}s 部署 ${s.operator} 失败：${reason}`);
      } else if (s.action === 'retreat') {
        if (slot?.unit) b.retreat(slot.unit.uid);
      } else if (slot?.unit) {
        // Manual skills wait until SP is ready.
        done = b.activateSkill(slot.unit.uid);
        if (done) log?.(`${b.time.toFixed(1)}s ${s.operator} 开启技能`);
      } else done = false;
      if (!done) break;
      pending.shift();
    }
  };
}
