/**
 * Headless battle runner.
 *   npm run sim -- <level id | level.json> [--plan plan.json] [--quiet]
 */
import { readFileSync } from 'node:fs';
import { Battle } from '../src/core/battle';
import { normalizePlan, planRunner, type PlanFile } from '../src/core/plan';
import { loadContentFromDir } from '../src/data/node';
import { LevelDef, formatZodError } from '../src/data/schema';
import { validateLevel } from '../src/data/registry';

const args = process.argv.slice(2);
const quiet = args.includes('--quiet');
const planIdx = args.indexOf('--plan');
const planPath = planIdx >= 0 ? args[planIdx + 1] : undefined;
const target = args.find((a, i) => !a.startsWith('--') && !(planIdx >= 0 && i === planIdx + 1));
if (!target) {
  console.error('usage: npm run sim -- <level id | level.json> [--plan plan.json] [--quiet]');
  process.exit(2);
}

const { content, issues } = loadContentFromDir('data');
for (const i of issues) console.warn(`⚠ ${i.source}\n  ${i.messages.join('\n  ')}`);

let level = content.levels.get(target);
if (!level) {
  const parsed = LevelDef.safeParse(JSON.parse(readFileSync(target, 'utf8')));
  if (!parsed.success) {
    console.error(formatZodError(parsed.error).join('\n'));
    process.exit(1);
  }
  const problems = validateLevel(parsed.data, content);
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  level = parsed.data;
}

const plan = normalizePlan(planPath ? (JSON.parse(readFileSync(planPath, 'utf8')) as PlanFile) : []);
const battle = new Battle(level, content, { squad: plan.squad });
const log = quiet ? undefined : (m: string) => console.log(m);
const runPlan = planRunner(plan.steps, log);
const names = new Map<number, string>();
const printEvents = (b: Battle) => {
  if (quiet) return;
  for (const e of b.drainEvents()) {
    const t = `${b.time.toFixed(1)}s`;
    if (e.type === 'spawn') {
      names.set(e.uid, e.enemy);
      console.log(`${t} 出现 ${e.enemy}#${e.uid}`);
    }
    else if (e.type === 'death') console.log(`${t} ${e.side === 'enemy' ? '击败' : '干员倒下'} #${e.uid}${names.get(e.uid) ? ` ${names.get(e.uid)}` : ''}`);
    else if (e.type === 'deploy') names.set(e.uid, e.operator);
    else if (e.type === 'leak') console.log(`${t} 敌人 #${e.uid} 进入蓝门 (-${e.lifeDamage})`);
    else if (e.type === 'skillStart') console.log(`${t} #${e.uid} 技能「${e.skill}」`);
  }
};
const status = battle.runToEnd(3600, (b) => {
  runPlan(b);
  printEvents(b);
});
printEvents(battle);

console.log(
  `\n结果：${status === 'won' ? '胜利' : status === 'lost' ? '失败' : '超时'}  ` +
    `用时 ${battle.time.toFixed(1)}s  击杀 ${battle.kills}/${battle.totalEnemies}  ` +
    `生命 ${battle.life}/${level.lifePoints}  漏怪 ${battle.leaked}  ${'★'.repeat(battle.stars)}`,
);
process.exit(status === 'won' ? 0 : 1);
