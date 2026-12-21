import { TICK_RATE } from '../../../core/battle';
import { describeStep } from '../../../core/plan';
import { saveJsonFile } from '../../../platform';
import { SPEEDS, type Speed } from '../../../sim/session';
import { h, toast } from '../../../ui/dom';
import { imgEl, UI_ICON } from '../../../ui/icons';
import { clockText, dateStamp, setClass, setHidden, setStyle, setText, type BattleCtx } from './shared';

export interface SimBar {
  /** Top-right transport: restart, back 5s, play/pause, single step, speed. */
  controls: HTMLElement;
  /** Bottom timeline strip. */
  timeline: HTMLElement;
  update(): void;
  togglePause(): void;
  setSpeed(s: Speed): void;
  /** Step the speed up / down the SPEEDS ladder. */
  nudgeSpeed(dir: 1 | -1): void;
  /** Classic F key: 1× ↔ 2×. */
  toggleSpeed(): void;
  /** Single-step `ticks` forward (pauses first). */
  step(ticks: number): void;
  /** Jump by `seconds` (negative = rewind). */
  jump(seconds: number): void;
  exportPlan(): void;
  importPlan(): void;
  closeMenus(): void;
}

const ACTION_CLASS: Record<string, string> = {
  deploy: 'deploy',
  retreat: 'retreat',
  skill: 'skill',
  spawn: 'sandbox',
  refillCost: 'sandbox',
  resetCooldowns: 'sandbox',
  clearEnemies: 'sandbox',
};

export function createSimBar(ctx: BattleCtx): SimBar {
  const { session, level, app } = ctx;
  const sandbox = level.category === 'sandbox';
  const lastSpawn = Math.max(0, ...level.waves.map((w) => w.time + Math.max(0, w.count - 1) * w.interval));

  // --- transport ------------------------------------------------------------
  const pauseBtn = h('button.sqbtn', { title: '暂停 / 继续 (空格)', onclick: () => togglePause() });
  const speedLabel = h('span');
  const speedMenu = h(
    'div.speed-menu.panel',
    { hidden: true },
    SPEEDS.map((s) => h('button', { dataset: { speed: String(s) }, onclick: () => (setSpeed(s), setHidden(speedMenu, true)) }, `${s}×`)),
  );
  const speedBtn = h('button.sqbtn.speed', { title: '速度（F 切换 1×/2×，- / = 调节）', onclick: () => setHidden(speedMenu, !speedMenu.hidden) }, speedLabel);
  const controls = h(
    'div.hud.hud-tr',
    h('button.sqbtn.to-start', { title: '回到开头，回放已记录的指令 (Home)', onclick: () => ctx.seek(0) }, imgEl('gi:previous-button')),
    h('button.sqbtn', { title: '后退 5 秒 (Shift + ,)', onclick: () => jump(-5) }, imgEl('gi:fast-backward-button')),
    pauseBtn,
    h('button.sqbtn', { title: '单步一帧 (.)，Shift + . 前进 1 秒', onclick: () => step(1) }, imgEl('gi:next-button')),
    h('div.speed-wrap', { onpointerleave: (e: PointerEvent) => e.pointerType === 'mouse' && setHidden(speedMenu, true) }, speedBtn, speedMenu),
  );

  // --- timeline ---------------------------------------------------------------
  const timeNow = h('b');
  const timeEnd = h('small');
  const tick = h('small.tick');
  const horizon = h('div.tl-horizon');
  const played = h('div.tl-played');
  const head = h('div.tl-head');
  const marks = h('div.tl-marks');
  const waves = h('div.tl-waves');
  const hoverLabel = h('div.tl-hover', { hidden: true });
  const track = h('div.tl-track', horizon, played, waves, marks, head, hoverLabel);
  const state = h('div.tl-state');
  const file = h<HTMLInputElement>('input', { type: 'file', accept: '.json,application/json', hidden: true });
  const timeline = h(
    'div.hud.simbar',
    h('div.tl-time', timeNow, timeEnd, tick),
    track,
    state,
    h('button.btn.sm.ghost', { title: '把编队和全部指令导出为方案 JSON（可用 npm run sim 无头运行）', onclick: () => exportPlan() }, imgEl('gi:save'), '导出'),
    h('button.btn.sm.ghost', { title: '导入方案 JSON，从头回放', onclick: () => importPlan() }, imgEl('gi:open-folder'), '导入'),
    file,
  );

  let duration = 60;
  let marksKey = '';
  let scrubbing: { id: number; wasPaused: boolean } | null = null;

  /** Visible timeline length: the level's wave schedule (plus slack) or what has been simulated. */
  function computeDuration(): number {
    const now = session.time;
    const hz = session.horizon / TICK_RATE;
    const base = sandbox ? Math.max(60, hz * 1.1, now * 1.1) : Math.max(30, lastSpawn + 30, hz * 1.05, now);
    return Math.ceil(base / 10) * 10;
  }

  function rebuildMarks(): void {
    const name = (id: string) => app.content.operators.get(id)?.name ?? app.content.enemies.get(id)?.name ?? id;
    const done = session.executed;
    marks.replaceChildren(
      ...session.entries.map((e, i) =>
        h(`i.${ACTION_CLASS[e.step.action] ?? 'deploy'}${i >= done ? '.future' : ''}`, {
          style: { left: `${((e.tick / TICK_RATE / duration) * 100).toFixed(3)}%` },
          title: `${clockText(e.tick / TICK_RATE)} ${describeStep(e.step, name)}`,
        }),
      ),
    );
    waves.replaceChildren(
      ...level.waves.map((w) => {
        const boss = app.content.enemies.get(w.enemy)?.level === 'boss';
        return h(`i${boss ? '.boss' : ''}`, {
          style: { left: `${((w.time / duration) * 100).toFixed(3)}%` },
          title: `${clockText(w.time)} ${name(w.enemy)} ×${w.count}`,
        });
      }),
    );
  }

  function update(): void {
    const b = session.battle;
    const d = computeDuration();
    if (d !== duration) {
      duration = d;
      marksKey = '';
    }
    const key = `${session.generation}:${session.entries.length}:${session.executed}:${duration}:${session.entries.at(-1)?.tick ?? 0}`;
    if (key !== marksKey) {
      marksKey = key;
      rebuildMarks();
    }
    const now = b.time / duration;
    const hz = Math.max(b.tickCount, session.horizon) / TICK_RATE / duration;
    setStyle(played, 'transform', `scaleX(${Math.min(1, now).toFixed(4)})`);
    setStyle(horizon, 'transform', `scaleX(${Math.min(1, hz).toFixed(4)})`);
    // The head spans the track; translating it by a percentage of its own width = of the track.
    setStyle(head, 'transform', `translateX(${(Math.min(1, now) * 100).toFixed(3)}%)`);
    setText(timeNow, clockText(b.time));
    setText(timeEnd, ` / ${clockText(duration)}`);
    setText(tick, `#${b.tickCount}`);
    const replay = session.replaying;
    setText(state, b.status !== 'running' ? (b.status === 'won' ? '已胜利' : '已失败') : replay ? '回放中' : session.paused ? '已暂停' : '记录中');
    setClass(state, 'replay', replay && b.status === 'running');
    setClass(state, 'rec', !replay && !session.paused && b.status === 'running');
    setText(speedLabel, `${session.speed}×`);
    setClass(speedBtn, 'on', session.speed !== 1);
    for (const btn of speedMenu.children) setClass(btn, 'on', (btn as HTMLElement).dataset.speed === String(session.speed));
    setClass(pauseBtn, 'on', session.paused);
    const icon = session.paused ? 'play' : 'pause';
    if (pauseBtn.dataset.icon !== icon) {
      pauseBtn.dataset.icon = icon;
      pauseBtn.replaceChildren(imgEl(session.paused ? UI_ICON.play : UI_ICON.pause));
    }
  }

  function togglePause(): void {
    session.paused = !session.paused;
  }

  function setSpeed(s: Speed): void {
    session.speed = s;
  }

  function nudgeSpeed(dir: 1 | -1): void {
    const i = SPEEDS.indexOf(session.speed);
    const next = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + dir))];
    setSpeed(next);
    ctx.hint(`速度 ${next}×`);
  }

  function step(ticks: number): void {
    session.paused = true;
    const n = session.step(ticks);
    // Effects age with game time; stepping is the only way it moves while paused.
    ctx.fx.update(n / TICK_RATE);
  }

  function jump(seconds: number): void {
    const target = session.tick + Math.round(seconds * TICK_RATE);
    ctx.seek(Math.max(0, Math.min(target, Math.max(session.tick, session.horizon))));
  }

  function exportPlan(): void {
    const plan = session.exportPlan();
    saveJsonFile(`plan-${level.id}-${dateStamp()}.json`, plan);
    toast(`已导出方案：${plan.squad.length} 名干员、${plan.steps.length} 条指令`);
  }

  function importPlan(): void {
    file.value = '';
    file.click();
  }

  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    if (!f) return;
    try {
      session.loadPlan(JSON.parse(await f.text()));
      ctx.restart(true);
      toast(`已导入方案「${f.name}」，从头回放`);
    } catch (err) {
      toast(`导入失败：${(err as Error).message}`, 'error', 6000);
    }
  });

  // Scrubbing: pointer-captured drag on the track; the battle pauses while you scrub.
  const fracAt = (clientX: number) => {
    const r = track.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
  };
  const scrubTo = (clientX: number) => {
    const limit = Math.max(session.tick, session.horizon);
    ctx.seek(Math.min(limit, Math.round(fracAt(clientX) * duration * TICK_RATE)));
  };
  track.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    track.setPointerCapture(e.pointerId);
    scrubbing = { id: e.pointerId, wasPaused: session.paused };
    session.paused = true;
    scrubTo(e.clientX);
  });
  track.addEventListener('pointermove', (e) => {
    const f = fracAt(e.clientX);
    setHidden(hoverLabel, false);
    setStyle(hoverLabel, 'left', `${(f * 100).toFixed(2)}%`);
    setText(hoverLabel, clockText(f * duration));
    if (scrubbing?.id === e.pointerId) scrubTo(e.clientX);
  });
  const endScrub = (e: PointerEvent) => {
    if (scrubbing?.id !== e.pointerId) return;
    session.paused = scrubbing.wasPaused;
    scrubbing = null;
  };
  track.addEventListener('pointerup', endScrub);
  track.addEventListener('pointercancel', endScrub);
  track.addEventListener('pointerleave', () => setHidden(hoverLabel, true));

  update();
  return {
    controls,
    timeline,
    update,
    togglePause,
    setSpeed,
    nudgeSpeed,
    toggleSpeed: () => setSpeed(session.speed === 1 ? 2 : 1),
    step,
    jump,
    exportPlan,
    importPlan,
    closeMenus: () => setHidden(speedMenu, true),
  };
}
