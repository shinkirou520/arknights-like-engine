import { TICK_RATE } from '../../../core/battle';
import { describeStep } from '../../../core/plan';
import { h, toast } from '../../../ui/dom';
import { imgEl } from '../../../ui/icons';
import { clockText, setClass, setHidden, setText, type BattleCtx } from './shared';

export interface Dock {
  el: HTMLElement;
  /** Toggle button for the top-left HUD row. */
  button: HTMLElement;
  /** Dock is expanded (the map makes room for it). */
  readonly open: boolean;
  toggle(force?: boolean): void;
  update(force?: boolean): void;
}

/** How often the statistics and log tables refresh (they are DOM tables, not canvas). */
const REFRESH_MS = 200;

/**
 * Left-hand simulator dock with three tabs:
 * - 工具 (sandbox levels only): refill cost, reset cooldowns, clear, spawn any enemy at any gate;
 * - 数据: damage / DPS / healing / damage taken per operator since the last reset;
 * - 指令: every command on the timeline; click one to jump there.
 */
export function createDock(ctx: BattleCtx): Dock {
  const { session, level, app } = ctx;
  const sandbox = level.category === 'sandbox';
  const cat = sandbox ? 'sandbox' : 'main';
  let tab = sandbox ? ctx.prefs.dockTab : ctx.prefs.dockTab === 'tools' ? 'stats' : ctx.prefs.dockTab;
  let lastRefresh = 0;
  let logKey = '';
  let statsKey = '';

  const tabs = new Map<typeof tab, HTMLElement>();
  const bodies = new Map<typeof tab, HTMLElement>();
  const tabBtn = (key: typeof tab, zh: string) => {
    const b = h('button.dock-tab', { onclick: () => select(key) }, zh);
    tabs.set(key, b);
    return b;
  };

  // --- tools ---------------------------------------------------------------
  const gates = session.battle.spawnPoints();
  const tools = sandbox ? buildTools() : null;
  function buildTools(): HTMLElement {
    const enemySel = h<HTMLSelectElement>('select', [...app.content.enemies.values()].map((e) => h('option', { value: e.id }, e.name)));
    // Red gates named by where they sit relative to each other.
    const sameX = gates.every((g) => g.x === gates[0].x);
    const sameY = gates.every((g) => g.y === gates[0].y);
    const gateName = (i: number) => {
      if (gates.length === 1) return '红门';
      if (gates.length === 2 && sameX) return i === 0 ? '上红门' : '下红门';
      if (gates.length === 2 && sameY) return i === 0 ? '左红门' : '右红门';
      if (gates.length === 3 && sameX) return ['上红门', '中红门', '下红门'][i];
      return `红门 ${i + 1}（${gates[i].x}, ${gates[i].y}）`;
    };
    const gateSel = h<HTMLSelectElement>(
      'select',
      gates.map((_, i) => h('option', { value: String(i) }, gateName(i))),
      gates.length > 1 ? h('option', { value: 'all' }, '全部红门') : null,
    );
    const countSel = h<HTMLSelectElement>('select', [1, 3, 5, 10].map((n) => h('option', { value: String(n) }, `×${n}`)));
    return h(
      'div.dock-body',
      h(
        'div.sb-row',
        h('button.btn.sm', { onclick: () => session.command({ action: 'refillCost' }) && toast('费用已补满') }, '补满费用'),
        h('button.btn.sm', { onclick: () => session.command({ action: 'resetCooldowns' }) && toast('冷却与技能 SP 已就绪') }, '清除冷却'),
        h('button.btn.sm.danger', { onclick: () => session.command({ action: 'clearEnemies' }) }, '清场'),
      ),
      h('div.sb-label', '生成敌人'),
      h(
        'div.sb-row',
        enemySel,
        gateSel,
        countSel,
        h(
          'button.btn.sm.primary',
          {
            onclick: () => {
              const targets = gateSel.value === 'all' ? gates : [gates[Number(gateSel.value)]];
              // Staggered on the game clock (pausing / seeking stay consistent).
              if (!session.spawn(enemySel.value, targets, Number(countSel.value))) toast('该敌人无法从这个红门到达蓝门', 'error');
            },
          },
          '生成',
        ),
      ),
      h('p.dock-note', '所有操作都会记录到时间轴，可回溯、导出为方案。'),
    );
  }

  // --- stats ---------------------------------------------------------------
  const statsList = h('div.sb-stats');
  const statsSpan = h('span.muted');
  const stats = h(
    'div.dock-body',
    h(
      'div.sb-label',
      h('span', '伤害统计 ', statsSpan),
      h('button.x', { title: '从当前时刻重新统计', onclick: () => (session.resetStats(), update(true)) }, '重置'),
    ),
    h('div.sb-stat.head', h('span', '干员'), h('span.num', '伤害'), h('span.num', 'DPS'), h('span.num', '治疗'), h('span.num', '承伤')),
    statsList,
  );

  // --- log ---------------------------------------------------------------
  const logList = h('div.dock-log');
  const logNote = h('p.dock-note');
  const log = h('div.dock-body', logNote, logList);

  bodies.set('stats', stats);
  bodies.set('log', log);
  if (tools) bodies.set('tools', tools);

  const button = h('button.sqbtn', { title: '数据与指令面板 (D)', onclick: () => toggle() }, imgEl('gi:histogram'));
  const el = h(
    'div.hud.dock.panel',
    h('div.dock-tabs', tools ? tabBtn('tools', '工具') : null, tabBtn('stats', '数据'), tabBtn('log', '指令'), h('button.dock-close', { title: '收起 (D)', onclick: () => toggle(false) }, '✕')),
    ...bodies.values(),
  );

  function select(key: typeof tab): void {
    tab = key;
    ctx.prefs.dockTab = key;
    ctx.savePrefs();
    update(true);
  }

  function toggle(force?: boolean): void {
    const open = force ?? !ctx.prefs.dockOpen[cat];
    ctx.prefs.dockOpen[cat] = open;
    ctx.savePrefs();
    ctx.invalidateLayout();
    update(true);
  }

  function update(force = false): void {
    const open = ctx.prefs.dockOpen[cat];
    setHidden(el, !open);
    setClass(button, 'on', open);
    setClass(ctx.root, 'dock-open', open);
    for (const [k, b] of tabs) setClass(b, 'on', k === tab);
    for (const [k, b] of bodies) setHidden(b, !open || k !== tab);
    if (!open) return;
    const now = performance.now();
    if (!force && now - lastRefresh < REFRESH_MS) return;
    lastRefresh = now;
    if (tab === 'stats') renderStats();
    else if (tab === 'log') renderLog();
  }

  function renderStats(): void {
    const b = session.battle;
    const secs = Math.max(1, b.time - session.statsStart);
    setText(statsSpan, `${secs.toFixed(0)}s`);
    const rows = [...session.tally.entries()].sort((x, y) => y[1].dmg + y[1].heal - (x[1].dmg + x[1].heal));
    const key = rows.map(([id, r]) => `${id}:${Math.round(r.dmg)}:${Math.round(r.heal)}:${Math.round(r.taken)}`).join('|') + `@${secs.toFixed(0)}`;
    if (key === statsKey) return;
    statsKey = key;
    statsList.replaceChildren(
      ...(rows.length
        ? rows.map(([id, r]) =>
            h(
              'div.sb-stat',
              h('span', app.content.operators.get(id)?.name ?? id),
              h('span.num', Math.round(r.dmg).toLocaleString()),
              h('span.num.dps', `${Math.round(r.dmg / secs)}`),
              h('span.num.heal', r.heal > 0 ? `+${Math.round(r.heal)}` : '—'),
              h('span.num.taken', Math.round(r.taken).toLocaleString()),
            ),
          )
        : [h('div.muted', '部署干员并攻击后显示伤害、DPS、治疗量与承受伤害')]),
    );
  }

  function renderLog(): void {
    const entries = session.entries;
    const done = session.executed;
    const key = `${session.generation}:${entries.length}:${done}:${entries.length ? entries[entries.length - 1].tick : 0}`;
    if (key === logKey) return;
    logKey = key;
    setText(
      logNote,
      entries.length
        ? `${entries.length} 条指令${done < entries.length ? `（${entries.length - done} 条待回放）` : ''} · 点击跳转`
        : '还没有指令。部署、撤退、开技能等操作都会按时间记录在这里。',
    );
    const name = (id: string) => app.content.operators.get(id)?.name ?? app.content.enemies.get(id)?.name ?? id;
    logList.replaceChildren(
      ...entries.map((e, i) =>
        h(
          `button.log-row${i >= done ? '.future' : ''}`,
          { onclick: () => ctx.seek(e.tick), title: '跳转到这条指令执行时' },
          h('span.t', clockText(e.tick / TICK_RATE)),
          h('span', describeStep(e.step, name)),
        ),
      ),
    );
    if (logList.lastElementChild && done === entries.length) logList.scrollTop = logList.scrollHeight;
  }

  update(true);
  return {
    el,
    button,
    get open() {
      return ctx.prefs.dockOpen[cat];
    },
    toggle,
    update,
  };
}
