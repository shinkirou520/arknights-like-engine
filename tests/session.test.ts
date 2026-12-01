import { describe, expect, it } from 'vitest';
import { Battle, TICK_RATE } from '../src/core/battle';
import { normalizePlan, PlanFile, planRunner } from '../src/core/plan';
import { SimSession, SPEEDS, tickOf } from '../src/sim/session';
import { content, plan } from './helpers';

/** Everything observable about a battle, rounded so it can be compared with toEqual. */
function snapshot(b: Battle) {
  const r = (n: number) => Math.round(n * 1e6) / 1e6;
  return {
    tick: b.tickCount,
    status: b.status,
    cost: r(b.cost),
    life: b.life,
    kills: b.kills,
    leaked: b.leaked,
    operators: b.operators.map((o) => [o.uid, o.def.id, r(o.hp), r(o.sp), o.skillActive]),
    enemies: b.enemies.map((e) => [e.uid, e.def.id, r(e.x), r(e.y), r(e.hp), e.phase]),
    slots: b.slots.map((s) => r(s.cooldown)),
  };
}

const levelOf = (id: string) => content.levels.get(id)!;

/** Drive a session with irregular frame times, like a real browser. */
function play(s: SimSession, maxSeconds = 600): void {
  const frames = [1 / 60, 1 / 30, 1 / 144, 0.05, 1 / 60];
  let i = 0;
  s.speed = 4;
  while (s.battle.status === 'running' && s.time < maxSeconds) s.advance(frames[i++ % frames.length]);
}

describe('plan files', () => {
  it.each(['1-1', '1-2', '1-3', '1-4'])('scripts/plans/%s.json matches the plan schema', (id) => {
    expect(PlanFile.safeParse(plan(id)).success).toBe(true);
  });
});

describe('SimSession', () => {
  it('replays a loaded plan exactly like the CLI runner', () => {
    const p = normalizePlan(plan('1-4'));
    const cli = new Battle(levelOf('1-4'), content, { squad: p.squad });
    cli.runToEnd(600, planRunner(p.steps));

    const s = new SimSession(levelOf('1-4'), content);
    s.loadPlan(plan('1-4'));
    play(s);
    expect(s.battle.status).toBe('won');
    expect(snapshot(s.battle)).toEqual(snapshot(cli));
  });

  it('records live commands into a plan that replays identically', () => {
    const lvl = levelOf('1-2');
    const p = normalizePlan(plan('1-2'));
    const live = new SimSession(lvl, content, { squad: p.squad });
    live.speed = 2;
    // Issue the scripted commands by hand at whatever frame they become possible.
    const todo = [...p.steps];
    const frames = [1 / 60, 1 / 30, 1 / 144, 0.05];
    let f = 0;
    while (live.battle.status === 'running' && live.time < 600) {
      while (todo.length && todo[0].time <= live.time + 1e-9) {
        const st = todo[0];
        let ok = false;
        if (st.action === 'deploy') ok = live.deploy(st.operator, st.x, st.y, st.dir);
        else if (st.action === 'skill') {
          const u = live.battle.slots.find((x) => x.def.id === st.operator)?.unit;
          ok = !!u && live.activateSkill(u.uid);
        } else if (st.action === 'retreat') {
          const u = live.battle.slots.find((x) => x.def.id === st.operator)?.unit;
          ok = !u || live.retreat(u.uid);
        }
        if (!ok) break;
        todo.shift();
      }
      live.advance(frames[f++ % frames.length]);
    }
    expect(live.battle.status).toBe('won');
    const exported = live.exportPlan();
    expect(exported.level).toBe('1-2');
    expect(PlanFile.safeParse(JSON.parse(JSON.stringify(exported))).success).toBe(true);

    // Replay in a fresh session…
    const replay = new SimSession(lvl, content);
    replay.loadPlan(JSON.parse(JSON.stringify(exported)));
    play(replay);
    expect(snapshot(replay.battle)).toEqual(snapshot(live.battle));
    expect([...replay.tally.entries()]).toEqual([...live.tally.entries()]);

    // …and with the CLI runner (`npm run sim -- 1-2 --plan exported.json`).
    const cli = new Battle(lvl, content, { squad: exported.squad });
    cli.runToEnd(600, planRunner(exported.steps));
    expect(snapshot(cli)).toEqual(snapshot(live.battle));
  });

  it('seeking back re-simulates the exact same moment', () => {
    const s = new SimSession(levelOf('1-3'), content);
    s.loadPlan(plan('1-3'));
    const at: Record<number, ReturnType<typeof snapshot>> = {};
    const marks = [5, 40, 75].map((t) => t * TICK_RATE);
    while (s.battle.status === 'running') {
      s.step(1);
      if (marks.includes(s.tick)) at[s.tick] = snapshot(s.battle);
    }
    const end = snapshot(s.battle);
    for (const m of [...marks].reverse()) {
      s.seek(m);
      expect(snapshot(s.battle)).toEqual(at[m]);
    }
    // Pending commands replay as time moves forward again.
    s.seek(s.horizon);
    expect(snapshot(s.battle)).toEqual(end);
  });

  it('branches when a command is issued during a replay', () => {
    const notices: string[] = [];
    const s = new SimSession(levelOf('1-1'), content, { onNotice: (m) => notices.push(m) });
    s.loadPlan(plan('1-1'));
    s.seekTime(30);
    const before = s.entries.length;
    const pendingBefore = s.entries.length - s.executed;
    expect(pendingBefore).toBeGreaterThan(0);
    expect(s.replaying).toBe(true);
    // Retreat someone who is on the field: a new command on a replayed timeline.
    const deployed = s.battle.operators[0];
    expect(s.retreat(deployed.uid)).toBe(true);
    expect(s.replaying).toBe(false);
    expect(s.entries.length).toBe(before - pendingBefore + 1);
    expect(notices.some((n) => n.includes('分支'))).toBe(true);
  });

  it('schedules staggered sandbox spawns on the game clock', () => {
    const s = new SimSession(levelOf('sandbox'), content);
    const gate = s.battle.spawnPoints()[0];
    expect(s.spawn('soldier', [gate], 3, 0.5)).toBe(true);
    expect(s.battle.enemies).toHaveLength(1);
    // Paused: wall-clock time passing must not spawn anything.
    s.paused = true;
    s.advance(5);
    expect(s.battle.enemies).toHaveLength(1);
    s.paused = false;
    s.step(tickOf(0.5));
    expect(s.battle.enemies).toHaveLength(2);
    s.step(tickOf(0.5));
    expect(s.battle.enemies).toHaveLength(3);
    const snap = snapshot(s.battle);
    // Seeking to the start keeps commands issued at tick 0 (the first spawn).
    s.seek(0);
    expect(s.battle.enemies).toHaveLength(1);
    s.seek(snap.tick);
    expect(snapshot(s.battle)).toEqual(snap);
  });

  it('caps the ticks simulated per frame after a long hitch', () => {
    const s = new SimSession(levelOf('sandbox'), content);
    s.speed = SPEEDS[SPEEDS.length - 1];
    const n = s.advance(10);
    expect(n).toBeLessThanOrEqual(96);
    expect(s.alpha).toBeLessThanOrEqual(1);
  });

  it('rejects plans for operators that do not exist', () => {
    const s = new SimSession(levelOf('1-1'), content);
    expect(() => s.loadPlan({ squad: [{ id: 'nobody' }], steps: [] })).toThrow(/nobody/);
    expect(() => s.loadPlan({ steps: [{ time: 0, action: 'fly' }] })).toThrow(/方案格式错误/);
  });
});
