import { Battle, DT, RETREAT_REFUND } from '../../core/battle';
import type { BattleEvent } from '../../core/events';
import type { Cell } from '../../core/grid';
import type { EnemyUnit, OperatorUnit } from '../../core/units';
import type { Direction, LevelDef, OperatorDef, SkillDef } from '../../data/schema';
import { EDITOR_LEVEL_ID } from '../../data/source';
import { Fx } from '../../render/fx';
import { Renderer, type Overlay } from '../../render/renderer';
import { ELEVATION } from '../../render/view';
import { h, toast } from '../../ui/dom';
import { CLASS_ICON, CLASS_NAME, enemyIcon, imgEl, opPortrait, skillIcon, STAT_ICON, UI_ICON } from '../../ui/icons';
import { loadSquad, stageHash, type App, type Screen } from '../app';
import { deckCard, diamonds, levelCode, levelTitle, rangeMini, skillMeta, stars } from '../components';

/** Game speed while choosing a tile/direction or inspecting a unit. */
const SLOW_MOTION = 0.2;
const PANELS_KEY = 'ak.hideInfoPanels';
/** CSS px reserved around the map for HUD: top, right, bottom, left. */
const PAD: [number, number, number, number] = [72, 24, 150, 24];

type Mode =
  | { kind: 'idle' }
  /** Choosing a tile. `dragging` = the card is being dragged (vs. armed by a click). */
  | { kind: 'placing'; opId: string; cell: Cell | null; dragging: boolean }
  /** Tile chosen; choosing a facing. `pressed` = a swipe/click is in progress. */
  | { kind: 'aiming'; opId: string; cell: Cell; dir: Direction; pressed: boolean; dist: number };

interface Tally {
  dmg: number;
  heal: number;
  taken: number;
}

export function battleScreen(app: App, level: LevelDef): Screen {
  const squad = loadSquad(app, level);
  let battle = new Battle(level, app.content, { squad });
  const canvas = h<HTMLCanvasElement>('canvas.stage');
  const renderer = new Renderer(canvas);
  const fx = new Fx();
  let mode: Mode = { kind: 'idle' };
  let selectedOp: number | undefined;
  /** Tab hides the unit info panels so they don't cover the map (remembered). */
  let panelsHidden = (() => {
    try {
      return localStorage.getItem(PANELS_KEY) === '1';
    } catch {
      return false;
    }
  })();
  /** Deck card being inspected (operator not on the field). */
  let inspectId: string | undefined;
  let selectedEnemy: number | undefined;
  let speed: 1 | 2 = 1;
  let paused = false;
  let acc = 0;
  let last = performance.now();
  let raf = 0;
  let clock = 0;
  let flash: { text: string; until: number } | null = null;
  let shownStatus = 'running';
  let lastLife = battle.life;
  let tally = new Map<string, Tally>();
  const uidToOp = new Map<number, string>();
  const cleanups: (() => void)[] = [];
  if (import.meta.env.DEV) Object.assign(window, { __battle: battle, __renderer: renderer });

  // ---------------------------------------------------------------------------
  // DOM
  // ---------------------------------------------------------------------------
  const kills = h('span.v');
  const life = h('span.v');
  const lifePlate = h('div.plate.life', imgEl(UI_ICON.life, '#7cc4ff'), life);
  const speedBtn = h('button.sqbtn', { title: '倍速 (F)', onclick: () => toggleSpeed() });
  const pauseBtn = h('button.sqbtn', { title: '暂停 (空格)', onclick: () => togglePause() });
  const costV = h('span.v');
  const costBar = h('i');
  const deployLeft = h('b');
  const deck = h('div.deck');
  const hint = h('div.hud.hint');
  const opInfo = h('div.hud.op-info.panel', { hidden: true });
  const enemyInfo = h('div.hud.enemy-info.panel', { hidden: true });
  const ctrl = h('div.op-ctrl', { hidden: true });
  const bossBar = h('div.hud.boss-bar', { hidden: true });
  const cards = new Map<string, HTMLElement>();
  const overlayLayer = h('div');
  const hiddenChip = h('button.hud.panel-chip', { hidden: true, onclick: () => (panelsHidden = false) }, h('b', 'TAB'), '显示信息面板');
  /** Battle time when damage statistics were last reset (sandbox DPS). */
  let statsStart = 0;
  let sandboxStats: HTMLElement | null = null;
  let statsTick = 0;
  const sandboxPanel = level.category === 'sandbox' ? buildSandboxPanel() : '';

  /** Testing tools shown only in sandbox levels. */
  function buildSandboxPanel(): HTMLElement {
    const enemySel = h<HTMLSelectElement>('select', [...app.content.enemies.values()].map((e) => h('option', { value: e.id }, e.name)));
    // Red gates named by where they sit relative to each other.
    const gates = battle.spawnPoints();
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
    const countSel = h<HTMLSelectElement>('select', [1, 3, 5].map((n) => h('option', { value: String(n) }, `×${n}`)));
    sandboxStats = h('div.sb-stats');
    const body = h(
      'div.sb-body',
      h(
        'div.sb-row',
        h('button.btn.sm', { onclick: () => (battle.refillCost(), toast('费用已补满')) }, '补满费用'),
        h('button.btn.sm', { onclick: () => (battle.resetCooldowns(), toast('冷却与技能 SP 已就绪')) }, '清除冷却'),
        h('button.btn.sm.danger', { onclick: () => battle.clearEnemies() }, '清场'),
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
              const n = Number(countSel.value);
              const targets = gateSel.value === 'all' ? gates : [gates[Number(gateSel.value)]];
              for (let i = 0; i < n; i++) {
                setTimeout(() => {
                  for (const g of targets) if (!battle.spawnAt(enemySel.value, g)) toast('该敌人无法从这个红门到达蓝门', 'error');
                }, i * 350);
              }
            },
          },
          '生成',
        ),
      ),
      h('div.sb-label', '伤害统计', h('button.x', { title: '重置统计', onclick: () => ((tally = new Map()), (statsStart = battle.time)) }, '重置')),
      sandboxStats,
    );
    const toggle = h('button.sb-toggle', { onclick: () => panel.classList.toggle('collapsed') }, h('b', '沙盒工具'), h('span.latin', 'SANDBOX'));
    const panel = h('div.sb-panel.panel', toggle, body);
    return panel;
  }

  function updateSandboxStats(): void {
    if (!sandboxStats || (statsTick = (statsTick + 1) % 15)) return;
    const secs = Math.max(1, battle.time - statsStart);
    const rows = [...tally.entries()].sort((a, b) => b[1].dmg + b[1].heal - (a[1].dmg + a[1].heal));
    sandboxStats.replaceChildren(
      ...(rows.length
        ? rows.map(([id, r]) =>
            h(
              'div.sb-stat',
              h('span', app.content.operators.get(id)?.name ?? id),
              h('span.num', Math.round(r.dmg).toLocaleString()),
              h('span.num.dps', `${Math.round(r.dmg / secs)}/s`),
              r.heal > 0 ? h('span.num.heal', `+${Math.round(r.heal)}`) : h('span'),
            ),
          )
        : [h('div.muted', '部署干员并攻击后显示伤害、DPS 与治疗量')]),
    );
  }

  const el = h(
    `div.screen.battle${level.category === 'sandbox' ? '.has-sandbox' : ''}`,
    canvas,
    h(
      'div.hud.hud-tl',
      h('button.sqbtn', { title: '菜单 (Esc)', onclick: () => openMenu() }, imgEl('gi:hamburger-menu')),
      sandboxPanel,
    ),
    h('div.hud.hud-tc', h('div.plate', imgEl(UI_ICON.enemy, '#ff8a8a'), kills), lifePlate),
    h('div.hud.hud-tr', speedBtn, pauseBtn),
    bossBar,
    opInfo,
    enemyInfo,
    ctrl,
    hint,
    hiddenChip,
    h(
      'div.hud.hud-br',
      h(
        'div.cost-row',
        h('div.deploy-left', '剩余可放置角色', deployLeft),
        h('div.cost-plate', imgEl(STAT_ICON.cost, '#ffffff'), costV, h('div.bar', costBar)),
      ),
      deck,
    ),
    overlayLayer,
  );

  function buildDeck(): void {
    cards.clear();
    deck.replaceChildren(
      ...battle.slots.map((slot) => {
        const c = deckCard(slot.def);
        c.title = `${slot.def.name}（${CLASS_NAME[slot.def.class]}）${slot.def.skills[slot.skillIndex] ? `\n技能：${slot.def.skills[slot.skillIndex].name}` : ''}`;
        c.addEventListener('pointerdown', (e) => onCardDown(slot.def.id, e));
        cards.set(slot.def.id, c);
        return c;
      }),
    );
  }

  function intro(): void {
    const en = level.category === 'sandbox' ? 'SANDBOX TEST' : 'OPERATION START';
    const b = h('div.hud.intro', h('div.box', h('div.en', en), h('div.zh', `${levelCode(level)}  ${levelTitle(level)}`)));
    overlayLayer.appendChild(b);
    setTimeout(() => b.remove(), 2300);
  }

  function restart(): void {
    battle = new Battle(level, app.content, { squad });
    if (import.meta.env.DEV) (window as unknown as { __battle: Battle }).__battle = battle;
    clearSelection();
    paused = false;
    acc = 0;
    shownStatus = 'running';
    lastLife = battle.life;
    tally = new Map();
    statsStart = 0;
    uidToOp.clear();
    fx.clear();
    overlayLayer.replaceChildren();
    buildDeck();
    updateButtons();
    intro();
  }

  // ---------------------------------------------------------------------------
  // Loop
  // ---------------------------------------------------------------------------
  const frame = (now: number): void => {
    const real = Math.min(0.25, (now - last) / 1000);
    last = now;
    const b = battle;
    const slow = inspecting();
    const scaled = paused || b.status !== 'running' ? 0 : real * speed * (slow ? SLOW_MOTION : 1);
    acc += scaled;
    clock += paused ? 0 : real;
    while (acc >= DT && b.status === 'running') {
      b.tick();
      acc -= DT;
    }
    const events = b.drainEvents();
    record(events);
    fx.consume(
      events,
      (x, y) => renderer.zAt(b.grid, x, y),
      (id) => app.content.enemies.get(id)?.level === 'boss',
    );
    if (events.some((e) => e.type === 'spawn' && app.content.enemies.get(e.enemy)?.level === 'boss')) warning();
    for (const e of events) if (e.type === 'phase') phaseBanner(e.phase, e.total, e.name);
    fx.update(scaled);

    if (selectedOp !== undefined && !b.operators.some((o) => o.uid === selectedOp)) selectedOp = undefined;
    if (selectedEnemy !== undefined && !b.enemies.some((e) => e.uid === selectedEnemy)) selectedEnemy = undefined;
    if (mode.kind !== 'idle' && b.canDeployIgnoringTile(mode.opId)) mode = { kind: 'idle' };

    // Keep the map clear of the sandbox tools panel while it is expanded.
    const sbOpen = sandboxPanel instanceof HTMLElement && !sandboxPanel.classList.contains('collapsed');
    renderer.layout(b.grid, sbOpen ? [PAD[0], PAD[1], PAD[2], 350] : PAD);
    renderer.render(b, b.status === 'running' ? acc / DT : 1, overlay(), fx, clock);
    updateHud();
    updateSandboxStats();
    raf = requestAnimationFrame(frame);
  };

  function record(events: BattleEvent[]): void {
    const t = (uid: number | undefined) => {
      const id = uid !== undefined ? uidToOp.get(uid) : undefined;
      if (!id) return undefined;
      let r = tally.get(id);
      if (!r) tally.set(id, (r = { dmg: 0, heal: 0, taken: 0 }));
      return r;
    };
    for (const e of events) {
      if (e.type === 'deploy') uidToOp.set(e.uid, e.operator);
      else if (e.type === 'damage') {
        const src = t(e.from);
        if (src && !uidToOp.has(e.uid)) src.dmg += e.amount;
        const victim = t(e.uid);
        if (victim) victim.taken += e.amount;
      } else if (e.type === 'heal') {
        const src = t(e.from);
        if (src && uidToOp.has(e.uid)) src.heal += e.amount;
      }
    }
  }

  function phaseBanner(n: number, total: number, name: string): void {
    const roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'][n - 1] ?? String(n);
    const w = h('div.hud.warning.phase', h('div', h('b', `PHASE ${roman}`), h('span', name ? `${name} · ${n}/${total}` : `第 ${n} 阶段`)));
    overlayLayer.appendChild(w);
    setTimeout(() => w.remove(), 2700);
  }

  function warning(): void {
    const w = h('div.hud.warning', h('div', h('b', 'WARNING'), h('span', '强 敌 出 现')));
    overlayLayer.appendChild(w);
    setTimeout(() => w.remove(), 2700);
  }

  function overlay(): Overlay {
    const o: Overlay = { selectedUid: selectedOp, focus: inspecting() };
    const m = mode;
    if (m.kind === 'idle') return o;
    const def = battle.slots.find((s) => s.def.id === m.opId)!.def;
    if (m.kind === 'placing') {
      o.highlight = validCells(m.opId);
      if (m.cell) o.ghost = { def, x: m.cell.x, y: m.cell.y, dir: null, valid: battle.canDeploy(m.opId, m.cell.x, m.cell.y) === null };
    } else {
      o.ghost = { def, x: m.cell.x, y: m.cell.y, dir: m.dir, valid: true };
    }
    return o;
  }

  function validCells(opId: string): Cell[] {
    const out: Cell[] = [];
    for (let y = 0; y < battle.grid.height; y++) {
      for (let x = 0; x < battle.grid.width; x++) if (battle.canDeploy(opId, x, y) === null) out.push({ x, y });
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------------
  const on = <K extends keyof WindowEventMap>(target: Window | HTMLElement, type: K, fn: (e: WindowEventMap[K]) => void) => {
    target.addEventListener(type, fn as EventListener);
    cleanups.push(() => target.removeEventListener(type, fn as EventListener));
  };

  function cssPos(e: PointerEvent): { x: number; y: number; inside: boolean } {
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const overDeck = (e.target as HTMLElement | null)?.closest?.('.hud');
    return { x, y, inside: !overDeck && x >= 0 && y >= 0 && x <= r.width && y <= r.height };
  }

  function onCardDown(opId: string, e: PointerEvent): void {
    e.preventDefault();
    const slot = battle.slots.find((s) => s.def.id === opId)!;
    // Already on the field: select the deployed operator instead.
    if (slot.unit) {
      mode = { kind: 'idle' };
      inspectId = selectedEnemy = undefined;
      selectedOp = slot.unit.uid;
      return;
    }
    if (mode.kind !== 'idle' && mode.opId === opId) {
      mode = { kind: 'idle' };
      inspectId = undefined;
      return;
    }
    selectedOp = selectedEnemy = undefined;
    inspectId = opId;
    const reason = battle.canDeployIgnoringTile(opId);
    if (reason) {
      mode = { kind: 'idle' };
      flash = { text: reason, until: performance.now() + 1200 };
      return;
    }
    mode = { kind: 'placing', opId, cell: null, dragging: true };
  }

  function clearSelection(): void {
    mode = { kind: 'idle' };
    selectedOp = selectedEnemy = inspectId = undefined;
  }

  const inspecting = () => mode.kind !== 'idle' || selectedOp !== undefined || selectedEnemy !== undefined || inspectId !== undefined;

  function enemyAt(cssX: number, cssY: number): EnemyUnit | undefined {
    const v = renderer.view;
    let best: EnemyUnit | undefined;
    let bestD = Infinity;
    for (const e of battle.enemies) {
      const s = Math.max(v.tile * 0.36, e.def.radius * 2 * v.tile * (e.def.level === 'boss' ? 1.2 : 1.3));
      const cx = v.css(v.sx(e.x));
      const cy = v.css(v.sy(e.y) - (e.flying ? v.tile * 0.42 : 0) - s * 0.45);
      const d = Math.hypot(cx - cssX, cy - cssY);
      if (d < v.css(s) * 0.75 && d < bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  }

  on(canvas, 'pointerdown', (e) => {
    const pos = cssPos(e);
    const cell = renderer.cellAt(pos.x, pos.y, battle.grid);
    if (mode.kind === 'placing') {
      if (cell && battle.canDeploy(mode.opId, cell.x, cell.y) === null) startAiming(mode.opId, cell);
      else clearSelection();
      return;
    }
    if (mode.kind === 'aiming') {
      if (aimDistance(mode.cell, pos) > 2.8) clearSelection();
      else {
        mode.pressed = true;
        aimAt(mode, pos);
      }
      return;
    }
    inspectId = undefined;
    const op = cell ? battle.operatorAt(cell.x, cell.y) : undefined;
    const en = op ? undefined : enemyAt(pos.x, pos.y);
    if (op) {
      selectedOp = op.uid === selectedOp ? undefined : op.uid;
      selectedEnemy = undefined;
    } else if (en) {
      selectedEnemy = en.uid === selectedEnemy ? undefined : en.uid;
      selectedOp = undefined;
    } else selectedOp = selectedEnemy = undefined;
  });
  on(window, 'pointermove', (e) => {
    const pos = cssPos(e);
    if (mode.kind === 'placing') mode.cell = pos.inside ? renderer.cellAt(pos.x, pos.y, battle.grid) : null;
    else if (mode.kind === 'aiming') aimAt(mode, pos);
  });
  on(window, 'pointerup', (e) => {
    const pos = cssPos(e);
    if (mode.kind === 'placing' && mode.dragging) {
      const cell = pos.inside ? renderer.cellAt(pos.x, pos.y, battle.grid) : null;
      if (cell && battle.canDeploy(mode.opId, cell.x, cell.y) === null) startAiming(mode.opId, cell);
      else if (!pos.inside && !mode.cell) mode.dragging = false; // released on the deck: keep the card armed
      else clearSelection();
    } else if (mode.kind === 'aiming' && mode.pressed) {
      mode.pressed = false;
      if (mode.dist > 0.35) confirmDeploy();
    }
  });
  on(canvas, 'contextmenu', (e) => {
    e.preventDefault();
    clearSelection();
  });
  on(window, 'keydown', (e) => {
    if ((e.target as HTMLElement).closest('input,textarea,select')) return;
    if (e.key === 'Tab') {
      e.preventDefault();
      panelsHidden = !panelsHidden;
      try {
        localStorage.setItem(PANELS_KEY, panelsHidden ? '1' : '0');
      } catch {
        // Preference only.
      }
      flash = { text: panelsHidden ? '信息面板已隐藏（Tab 显示）' : '信息面板已显示（Tab 隐藏）', until: performance.now() + 1200 };
    } else if (e.key === 'Escape') {
      if (inspecting()) clearSelection();
      else openMenu();
    } else if (e.key === ' ') {
      e.preventDefault();
      togglePause();
    } else if (e.key === 'f' || e.key === 'F') toggleSpeed();
    else if (mode.kind === 'aiming') {
      const dirs: Record<string, Direction> = { ArrowRight: 'right', ArrowLeft: 'left', ArrowUp: 'up', ArrowDown: 'down' };
      if (dirs[e.key]) {
        e.preventDefault();
        mode.dir = dirs[e.key];
      } else if (e.key === 'Enter') confirmDeploy();
    } else if (selectedOp !== undefined) {
      if (e.key === 's' || e.key === 'S') useSkill();
      if (e.key === 'r' || e.key === 'R') retreatSelected();
    }
  });

  function startAiming(opId: string, cell: Cell): void {
    mode = { kind: 'aiming', opId, cell, dir: defaultDir(cell), pressed: false, dist: 0 };
  }

  /** Face away from the nearest goal, towards incoming enemies. */
  function defaultDir(cell: Cell): Direction {
    const g = battle.grid;
    let best: { dx: number; dy: number; d: number } | null = null;
    for (let y = 0; y < g.height; y++) {
      for (let x = 0; x < g.width; x++) {
        if (g.tile(x, y) !== 'G') continue;
        const d = Math.abs(x - cell.x) + Math.abs(y - cell.y);
        if (!best || d < best.d) best = { dx: x - cell.x, dy: y - cell.y, d };
      }
    }
    if (!best) return 'right';
    if (Math.abs(best.dx) >= Math.abs(best.dy)) return best.dx > 0 ? 'left' : 'right';
    return best.dy > 0 ? 'up' : 'down';
  }

  function aimVector(cell: Cell, pos: { x: number; y: number }): [number, number] {
    const z = ELEVATION[battle.grid.tile(cell.x, cell.y)];
    const p = renderer.view.groundPoint(pos.x, pos.y, z);
    return [p.x - (cell.x + 0.5), p.y - (cell.y + 0.5)];
  }

  function aimDistance(cell: Cell, pos: { x: number; y: number }): number {
    return Math.hypot(...aimVector(cell, pos));
  }

  function aimAt(m: Extract<Mode, { kind: 'aiming' }>, pos: { x: number; y: number }): void {
    const [dx, dy] = aimVector(m.cell, pos);
    m.dist = Math.hypot(dx, dy);
    if (m.dist < 0.35) return;
    m.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
  }

  function confirmDeploy(): void {
    if (mode.kind !== 'aiming') return;
    battle.deploy(mode.opId, mode.cell.x, mode.cell.y, mode.dir);
    mode = { kind: 'idle' };
    inspectId = undefined;
  }

  function useSkill(): void {
    if (selectedOp !== undefined && battle.activateSkill(selectedOp)) selectedOp = undefined;
  }

  function retreatSelected(): void {
    if (selectedOp === undefined) return;
    battle.retreat(selectedOp);
    selectedOp = undefined;
  }

  function toggleSpeed(): void {
    speed = speed === 1 ? 2 : 1;
    updateButtons();
  }

  function togglePause(): void {
    paused = !paused;
    updateButtons();
  }

  function updateButtons(): void {
    speedBtn.textContent = `${speed}X`;
    speedBtn.classList.toggle('on', speed === 2);
    pauseBtn.replaceChildren(imgEl(paused ? UI_ICON.play : UI_ICON.pause));
    pauseBtn.classList.toggle('on', paused);
  }

  function exit(): void {
    if (level.id === EDITOR_LEVEL_ID) location.href = 'editor.html';
    else app.go(stageHash(level));
  }

  function openMenu(): void {
    if (overlayLayer.querySelector('.pause-veil') || battle.status !== 'running') return;
    const wasPaused = paused;
    paused = true;
    updateButtons();
    const close = () => {
      veil.remove();
      paused = wasPaused;
      updateButtons();
    };
    const veil = h(
      'div.pause-veil',
      h(
        'div.box.panel',
        h('div.title-block', h('span.zh', '暂停'), h('span.en', 'Paused')),
        h('div.rule'),
        h('button.btn', { onclick: close }, '继续作战'),
        h('button.btn', { onclick: () => (veil.remove(), restart()) }, '重新开始'),
        h('button.btn', { onclick: () => app.go(`#/squad/${encodeURIComponent(level.id)}`) }, '调整编队'),
        h('button.btn.danger', { onclick: exit }, level.category === 'sandbox' ? '退出测试' : '放弃作战'),
      ),
    );
    veil.addEventListener('pointerdown', (e) => e.target === veil && close());
    overlayLayer.appendChild(veil);
  }

  // ---------------------------------------------------------------------------
  // HUD
  // ---------------------------------------------------------------------------
  let panelKey: string | undefined;
  let enemyPanelKey: string | undefined;

  function updateHud(): void {
    const b = battle;
    costV.textContent = String(Math.floor(b.cost + 1e-9));
    costBar.style.width = `${b.cost >= b.level.maxCost ? 100 : (b.cost % 1) * 100}%`;
    deployLeft.textContent = String(b.level.deployLimit - b.deployedCount);
    if (b.sandbox) {
      // Sandbox: no wave total or life to track, just what has been defeated.
      kills.replaceChildren(h('small', '击败 '), String(b.kills));
      life.textContent = '∞';
    } else {
      kills.replaceChildren(String(b.kills + b.leaked), h('small', `/${b.totalEnemies}`));
      life.textContent = String(b.life);
    }
    if (b.life < lastLife) {
      lifePlate.classList.remove('hurt');
      void lifePlate.offsetWidth;
      lifePlate.classList.add('hurt');
    }
    lastLife = b.life;

    for (const slot of b.slots) {
      const card = cards.get(slot.def.id)!;
      const reason = b.canDeployIgnoringTile(slot.def.id);
      card.classList.toggle('deployed', !!slot.unit);
      card.classList.toggle('poor', reason === '费用不足');
      card.classList.toggle('limit', reason === '已达部署上限');
      card.classList.toggle('active', mode.kind !== 'idle' && mode.opId === slot.def.id);
      const cd = card.querySelector<HTMLElement>('.cd')!;
      cd.hidden = slot.cooldown <= 0;
      if (slot.cooldown > 0) cd.textContent = slot.cooldown.toFixed(slot.cooldown < 10 ? 1 : 0);
    }

    if (flash && performance.now() > flash.until) flash = null;
    hint.textContent = flash
      ? flash.text
      : mode.kind === 'placing'
        ? '拖到绿色格子上部署 · 右键 / Esc 取消'
        : mode.kind === 'aiming'
          ? '向攻击方向拖动后松开 · 方向键 + Enter 也可以'
          : paused
            ? '已暂停 · 空格继续'
            : '';

    updateOpPanel();
    updateEnemyPanel();
    hiddenChip.hidden = !(panelsHidden && (selectedOp !== undefined || selectedEnemy !== undefined || inspectId !== undefined));
    updateBossBar();
    if (b.status !== shownStatus) {
      shownStatus = b.status;
      setTimeout(showResult, 900);
    }
  }

  function updateOpPanel(): void {
    const op = battle.operators.find((o) => o.uid === selectedOp);
    const slot = !op && inspectId ? battle.slots.find((x) => x.def.id === inspectId) : undefined;
    if (!op && !slot) {
      opInfo.hidden = true;
      ctrl.hidden = true;
      panelKey = undefined;
      return;
    }
    opInfo.hidden = panelsHidden;
    ctrl.hidden = !op;
    const key = op ? `u${op.uid}` : `s${slot!.def.id}`;
    if (panelKey !== key) {
      panelKey = key;
      if (op) buildOpPanel(op.def, op.skill, op);
      else buildOpPanel(slot!.def, slot!.def.skills[slot!.skillIndex]);
    }
    const set = (sel: string, v: string, trend: -1 | 0 | 1 = 0) => {
      const n = opInfo.querySelector(sel)!;
      n.textContent = v;
      n.classList.toggle('up', trend > 0);
      n.classList.toggle('down', trend < 0);
    };
    if (!op) {
      // Deck card: base values plus deploy status.
      const d = slot!.def;
      set('.v-hp', String(d.hp));
      set('.v-atk', String(d.atk));
      set('.v-def', String(d.def));
      set('.v-res', String(d.res));
      set('.v-block', String(d.blockCount));
      set('.v-aspd', `${d.attackInterval}s`);
      const reason = battle.canDeployIgnoringTile(d.id);
      opInfo.querySelector('.statuses')!.replaceChildren(
        h('span.tag', `费用 ${d.cost}`),
        h('span.tag', `再部署 ${d.redeployTime}s`),
        slot!.cooldown > 0 ? h('span.tag.danger', `冷却中 ${slot!.cooldown.toFixed(1)}s`) : reason ? h('span.tag.danger', reason) : h('span.tag.ok', '可部署'),
      );
      return;
    }
    const s = op.stats;
    set('.v-hp', `${Math.ceil(op.hp)}/${Math.round(op.maxHp)}`);
    set('.v-atk', String(Math.round(s.get('atk'))), s.trend('atk'));
    set('.v-def', String(Math.round(s.get('def'))), s.trend('def'));
    set('.v-res', String(Math.round(s.get('res'))), s.trend('res'));
    set('.v-block', `${op.blockUsed()}/${op.blockCapacity()}`, s.trend('blockCount'));
    set('.v-aspd', `${s.attackCooldown().toFixed(2)}s`, (-s.trend('aspd') || s.trend('attackInterval')) as -1 | 0 | 1);
    opInfo.querySelector('.statuses')!.replaceChildren(...statusTags(op));

    // Controls next to the operator: retreat (top-left) and skill (bottom-right).
    const p = renderer.operatorScreen(battle.grid, op);
    const retreat = ctrl.querySelector<HTMLElement>('.ctrl-retreat')!;
    retreat.style.left = `${p.x - p.size * 1.05}px`;
    retreat.style.top = `${p.y - p.size * 0.75}px`;
    const skillBtn = ctrl.querySelector<HTMLElement>('.ctrl-skill');
    if (skillBtn && op.skill) {
      skillBtn.style.left = `${p.x + p.size * 1.1}px`;
      skillBtn.style.top = `${p.y + p.size * 0.6}px`;
      const ratio = op.skillActive ? op.skillRemaining / op.skillDuration : op.sp / op.skill.spCost;
      skillBtn.querySelector('circle.prog')!.setAttribute('stroke-dasharray', `${Math.min(1, ratio) * 213.6} 213.6`);
      skillBtn.classList.toggle('ready', op.skillReady);
      skillBtn.classList.toggle('active', op.skillActive);
      skillBtn.querySelector('small')!.textContent = op.skillActive
        ? `${op.skillRemaining.toFixed(1)}s`
        : op.hasStatus('silence') || op.hasStatus('stun')
          ? '无法使用'
          : op.skillReady
            ? op.skill.trigger === 'manual' && !op.skill.strike
              ? 'READY'
              : 'AUTO'
            : `${Math.floor(op.sp)}/${op.skill.spCost}`;
    }
  }

  /** Live status chips for the info panels. */
  function statusTags(u: OperatorUnit | EnemyUnit): HTMLElement[] {
    const out: HTMLElement[] = [];
    const names = { stun: '眩晕', root: '束缚', silence: '沉默' } as const;
    for (const [st, left] of u.statuses) out.push(h('span.tag.danger', `${names[st]} ${left.toFixed(1)}s`));
    const sh = u.shieldTotal();
    if (sh > 0) out.push(h('span.tag.blue', `护盾 ${Math.round(sh)}`));
    const st = u.stats;
    if (u.side === 'enemy') {
      if (u.untargetable) out.push(h('span.tag', `转换中 ${u.transition.toFixed(1)}s`));
      if (st.trend('speed') < 0) out.push(h('span.tag.blue', `减速 ${Math.round((1 - st.get('speed') / Math.max(1e-6, st.getBase('speed'))) * 100)}%`));
    }
    if (st.trend('damageTaken') > 0) out.push(h('span.tag.danger', `脆弱 +${Math.round((st.get('damageTaken') - 1) * 100)}%`));
    if (st.trend('damageTaken') < 0) out.push(h('span.tag.ok', `减伤 ${Math.round((1 - st.get('damageTaken')) * 100)}%`));
    if (st.get('dodge') > 0) out.push(h('span.tag', `闪避 ${Math.round(st.get('dodge') * 100)}%`));
    if (st.get('hpRegen') > 0) out.push(h('span.tag.ok', `回复 ${Math.round(st.get('hpRegen'))}/s`));
    if (u.side === 'operator' && u.skillActive) out.push(h('span.tag', `技能中 ${u.skillRemaining.toFixed(1)}s`));
    return out;
  }

  function buildOpPanel(d: OperatorDef, skill: SkillDef | undefined, op?: OperatorUnit): void {
    const kv = (icon: string, k: string, cls: string) => [h('span.k', imgEl(icon), k), h(`span.v.${cls}`)];
    opInfo.style.setProperty('--oc', d.color ?? '#777');
    opInfo.replaceChildren(
      h(
        'div.hero',
        imgEl(opPortrait(d), '#ffffff'),
        h(
          'div.info',
          stars(d.rarity),
          h('div.nm', d.name),
          h('div.muted', { style: 'display:flex;gap:6px;align-items:center;font-size:12px' }, imgEl(CLASS_ICON[d.class]), CLASS_NAME[d.class], op ? null : ' · 未部署'),
        ),
      ),
      h(
        'div.body',
        h('div.statuses'),
        h(
          'div.kv',
          kv(STAT_ICON.hp, '生命', 'v-hp'),
          kv(STAT_ICON.block, '阻挡', 'v-block'),
          kv(STAT_ICON.atk, '攻击', 'v-atk'),
          kv(STAT_ICON.aspd, '间隔', 'v-aspd'),
          kv(STAT_ICON.def, '防御', 'v-def'),
          kv(STAT_ICON.res, '法抗', 'v-res'),
        ),
        op ? null : h('div.range-row', h('span.muted', '攻击范围'), rangeMini(d.range)),
        d.talents.length ? h('div.talents', d.talents.map((t) => h('div', h('b', t.name), t.description))) : null,
        skill
          ? h(
              'div.skill',
              h('div.t', imgEl(skillIcon(skill), '#ffd23f'), h('b', skill.name)),
              h('div.muted', skillMeta(skill).join(' · ')),
              h('p', skill.description),
            )
          : null,
      ),
    );
    if (!op) {
      ctrl.replaceChildren();
      return;
    }
    const retreat = h(
      'button.ctrl-retreat',
      { title: '撤退 (R)', onclick: () => retreatSelected() },
      imgEl(UI_ICON.retreat, '#ff6b72'),
      h('small', `+${Math.floor(d.cost * RETREAT_REFUND)}`),
    );
    const children: HTMLElement[] = [retreat];
    if (skill) {
      const manual = skill.trigger === 'manual' && !skill.strike;
      const btn = h(`button.ctrl-skill${manual ? '' : '.passive'}`, { title: manual ? '开启技能 (S)' : '自动触发技能', onclick: () => manual && useSkill() });
      btn.innerHTML = `<svg viewBox="0 0 76 76"><circle cx="38" cy="38" r="34" fill="rgba(0,0,0,.6)" stroke="rgba(255,255,255,.15)" stroke-width="4"/><circle class="prog" cx="38" cy="38" r="34" fill="none" stroke="#ffd23f" stroke-width="4" stroke-dasharray="0 213.6" transform="rotate(-90 38 38)"/></svg>`;
      btn.appendChild(h('div.face', imgEl(skillIcon(skill), '#ffd23f')));
      btn.appendChild(h('small'));
      children.push(btn);
    }
    ctrl.replaceChildren(...children);
  }

  function updateEnemyPanel(): void {
    const e = battle.enemies.find((x) => x.uid === selectedEnemy);
    if (!e) {
      enemyInfo.hidden = true;
      enemyPanelKey = undefined;
      return;
    }
    enemyInfo.hidden = panelsHidden;
    const key = `${e.uid}:${e.phase}`;
    if (enemyPanelKey !== key) {
      enemyPanelKey = key;
      const d = e.def;
      const phase = e.phase > 0 ? e.baseDef.phases[e.phase - 1] : undefined;
      const kv = (icon: string, k: string, cls: string) => [h('span.k', imgEl(icon), k), h(`span.v.${cls}`)];
      enemyInfo.replaceChildren(
        h(
          'div.hero',
          imgEl(enemyIcon(d), '#fff4f0'),
          h(
            'div',
            h('div', { style: 'font-size:20px;font-weight:700' }, d.name),
            h('span.tag.danger', { elite: '精英', boss: '首领', normal: '普通' }[d.level]),
            d.motion === 'fly' ? h('span.tag.blue', '空中') : null,
            e.phaseCount > 1 ? h('span.tag', `阶段 ${e.phase + 1}/${e.phaseCount}${phase?.name ? ` · ${phase.name}` : ''}`) : null,
          ),
        ),
        h(
          'div.body',
          h('div.statuses'),
          h(
            'div.kv',
            kv(STAT_ICON.hp, '生命', 'e-hp'),
            kv(STAT_ICON.atk, '攻击', 'e-atk'),
            kv(STAT_ICON.def, '防御', 'e-def'),
            kv(STAT_ICON.res, '法抗', 'e-res'),
            kv('gi:walk', '速度', 'e-spd'),
            kv(STAT_ICON.aspd, '间隔', 'e-int'),
            kv(STAT_ICON.block, '阻挡占用', 'e-bc'),
            kv('gi:weight', '重量', 'e-w'),
          ),
          phase?.description ? h('p', phase.description) : d.description ? h('p', d.description) : null,
          d.talents.map((t) => h('div', h('b', { style: 'color:var(--accent)' }, `${t.name} `), t.description)),
          d.immunities.length ? h('p', `免疫：${d.immunities.map((i) => ({ stun: '眩晕', root: '束缚', silence: '沉默', slow: '减速' })[i]).join('、')}`) : null,
          e.phase < e.baseDef.phases.length ? h('p.muted', `还有 ${e.baseDef.phases.length - e.phase} 个后续阶段`) : null,
        ),
      );
    }
    const set = (sel: string, v: string, trend: -1 | 0 | 1 = 0) => {
      const n = enemyInfo.querySelector(sel)!;
      n.textContent = v;
      n.classList.toggle('up', trend > 0);
      n.classList.toggle('down', trend < 0);
    };
    const s = e.stats;
    set('.e-hp', `${Math.ceil(e.hp)}/${Math.round(e.maxHp)}`);
    set('.e-atk', String(Math.round(s.get('atk'))), s.trend('atk'));
    set('.e-def', String(Math.round(s.get('def'))), s.trend('def'));
    set('.e-res', String(Math.round(s.get('res'))), s.trend('res'));
    set('.e-spd', s.get('speed').toFixed(2), s.trend('speed'));
    set('.e-int', `${s.attackCooldown().toFixed(2)}s`);
    set('.e-bc', e.def.unblockable ? '无法阻挡' : e.def.blockCost === 0 ? '0（不占用）' : String(e.def.blockCost));
    set('.e-w', String(e.def.weight));
    enemyInfo.querySelector('.statuses')!.replaceChildren(...statusTags(e));
  }

  function updateBossBar(): void {
    const boss = battle.enemies.find((e) => e.def.level === 'boss');
    if (!boss) {
      bossBar.hidden = true;
      return;
    }
    const key = `${boss.uid}:${boss.phase}`;
    if (bossBar.hidden || bossBar.dataset.key !== key) {
      bossBar.hidden = false;
      bossBar.dataset.key = key;
      const phase = boss.phase > 0 ? boss.baseDef.phases[boss.phase - 1] : undefined;
      bossBar.replaceChildren(
        h(
          'div.nm',
          h('b', boss.def.name, phase?.name ? ` · ${phase.name}` : ''),
          boss.phaseCount > 1 ? h('span.pips', Array.from({ length: boss.phaseCount }, (_, i) => h(`i${i <= boss.phase ? '.on' : ''}`))) : null,
          h('span.num'),
        ),
        h('div.bar', h('i.hp'), h('i.sh')),
      );
    }
    const hp = boss.hp / boss.maxHp;
    const sh = Math.min(1 - hp, boss.shieldTotal() / boss.maxHp);
    bossBar.querySelector<HTMLElement>('i.hp')!.style.width = `${hp * 100}%`;
    const shEl = bossBar.querySelector<HTMLElement>('i.sh')!;
    shEl.style.left = `${hp * 100}%`;
    shEl.style.width = `${sh * 100}%`;
    bossBar.querySelector('.num')!.textContent = boss.untargetable ? '转换中…' : `${Math.ceil(boss.hp)} / ${Math.round(boss.maxHp)}`;
  }

  function showResult(): void {
    const b = battle;
    if (b.status === 'running') return;
    const won = b.status === 'won';
    void app.source
      .addRecord(level.id, { won, stars: b.stars, time: b.time })
      .then(() => app.source.records())
      .then((r) => (app.records = r))
      .catch(() => {});
    const rows = [...tally.entries()].sort((x, y) => y[1].dmg + y[1].heal - (x[1].dmg + x[1].heal));
    const max = Math.max(1, ...rows.map(([, r]) => Math.max(r.dmg, r.heal)));
    const box = h(
      `div.result.${b.status}`,
      h(
        'div.l',
        h('div.en', won ? 'MISSION ACCOMPLISHED' : 'MISSION FAILED'),
        h('div.zh', won ? (b.stars === 3 ? '完美作战' : '作战成功') : '作战失败'),
        diamonds(b.stars),
        h(
          'div.meta',
          h('div', h('b', `${b.time.toFixed(1)}s`), '作战用时'),
          h('div', h('b', `${b.kills}/${b.totalEnemies}`), '击败敌人'),
          h('div', h('b', `${b.life}/${b.level.lifePoints}`), '剩余生命'),
        ),
        h(
          'div.actions',
          h('button.btn.primary.big', { onclick: () => restart() }, h('span.zh', '再次作战'), h('span.en', 'RETRY')),
          h('button.btn', { style: 'height:64px', onclick: () => app.go(`#/squad/${encodeURIComponent(level.id)}`) }, '调整编队'),
          h('button.btn', { style: 'height:64px', onclick: exit }, '返回'),
        ),
      ),
      h(
        'div.r',
        h('h4', '作战记录', h('span.latin', 'BATTLE RECORD')),
        h(
          'div.statlist',
          rows.length
            ? rows.map(([id, r]) => {
                const d = app.content.operators.get(id)!;
                return h(
                  'div.statrow',
                  imgEl(d.icon ?? CLASS_ICON[d.class], '#ffffff'),
                  h('div', h('b', d.name), h('div.muted', { style: 'font-size:11px' }, `承受 ${Math.round(r.taken)}`)),
                  h(
                    'div.bars',
                    h('div', h('i', { style: { width: `${(r.dmg / max) * 100}%` } }), Math.round(r.dmg)),
                    r.heal > 0 ? h('div', h('i.heal', { style: { width: `${(r.heal / max) * 100}%` } }), `+${Math.round(r.heal)}`) : null,
                  ),
                );
              })
            : h('p.muted', '没有部署干员'),
        ),
      ),
    );
    overlayLayer.appendChild(box);
  }

  buildDeck();
  updateButtons();
  intro();
  raf = requestAnimationFrame(frame);

  return {
    el,
    destroy() {
      cancelAnimationFrame(raf);
      for (const c of cleanups) c();
    },
  };
}
