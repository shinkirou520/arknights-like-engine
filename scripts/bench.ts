/**
 * Headless simulation benchmark: runs every scripted level plan plus a crowded sandbox
 * stress scene and reports ticks per second.
 *   npm run bench
 */
import { Battle } from '../src/core/battle';
import { normalizePlan, planRunner, type PlanFile } from '../src/core/plan';
import { loadContentFromDir } from '../src/data/node';
import { readFileSync } from 'node:fs';

const { content } = loadContentFromDir('data');

function timeIt(label: string, run: () => number): void {
  // Warm up the JIT, then take the best of several runs.
  run();
  let best = Infinity;
  let ticks = 0;
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    ticks = run();
    best = Math.min(best, performance.now() - t0);
  }
  console.log(`${label.padEnd(22)} ${String(ticks).padStart(6)} ticks  ${best.toFixed(1).padStart(7)} ms  ${Math.round(ticks / (best / 1000)).toLocaleString().padStart(10)} ticks/s`);
}

for (const id of ['1-1', '1-2', '1-3', '1-4']) {
  const level = content.levels.get(id)!;
  const plan = normalizePlan(JSON.parse(readFileSync(`scripts/plans/${id}.json`, 'utf8')) as PlanFile);
  timeIt(`level ${id}`, () => {
    const b = new Battle(level, content, { squad: plan.squad });
    const run = planRunner(plan.steps);
    b.runToEnd(3600, (x) => {
      run(x);
      x.drainEvents();
    });
    return b.tickCount;
  });
}

// Stress: every operator deployed in the sandbox with a steady stream of every enemy type.
const sandbox = content.levels.get('sandbox')!;
timeIt('sandbox stress', () => {
  const b = new Battle(sandbox, content, { squad: [...content.operators.keys()].map((id) => ({ id })) });
  const spots: { x: number; y: number }[] = [];
  for (let y = 0; y < b.grid.height; y++) for (let x = 0; x < b.grid.width; x++) if (b.grid.deployable(x, y)) spots.push({ x, y });
  for (const s of b.slots) {
    b.refillCost();
    const spot = spots.find((p) => b.canDeploy(s.def.id, p.x, p.y) === null);
    if (spot) b.deploy(s.def.id, spot.x, spot.y, 'left');
  }
  const gates = b.spawnPoints();
  const enemies = [...content.enemies.keys()];
  let k = 0;
  for (let t = 0; t < 30 * 120; t++) {
    if (t % 15 === 0) for (const g of gates) b.spawnAt(enemies[k++ % enemies.length], g);
    b.tick();
    b.drainEvents();
  }
  return b.tickCount;
});
