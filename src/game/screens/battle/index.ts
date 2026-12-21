import type { Battle } from '../../../core/battle';
import type { LevelDef } from '../../../data/schema';
import { EDITOR_LEVEL_ID } from '../../../data/source';
import { keepScreenOn } from '../../../platform';
import { Fx } from '../../../render/fx';
import { Renderer, type Overlay } from '../../../render/renderer';
import { SimSession, SLOW_MOTION } from '../../../sim/session';
import { h, toast } from '../../../ui/dom';
import { images, imgEl } from '../../../ui/icons';
import { loadSquad, stageHash, type App, type Screen } from '../../app';
import { createDock } from './dock';
import { createHud } from './hud';
import { createInput } from './input';
import { createPanels } from './panels';
import { openMenu, showResult } from './result';
import { loadPrefs, QUALITY_DPR, savePrefs, type BattleCtx, type Selection } from './shared';
import { createSimBar } from './simbar';

/** CSS px kept clear around the map at the sides; top / bottom follow the measured HUD. */
const SIDE_PAD = 24;

/**
 * Battle simulator screen: the map, HUD and deck, plus simulator controls (speeds, single-step,
 * timeline scrubbing / rewind, command log, statistics, plan export / import).
 */
export function battleScreen(app: App, level: LevelDef): Screen {
  const prefs = loadPrefs();
  const canvas = h<HTMLCanvasElement>('canvas.stage');
  const renderer = new Renderer(canvas);
  const fx = new Fx();
  fx.bodyOf = renderer.bodyOf;
  const overlay = h('div.overlay-layer');
  const root = h(`div.screen.battle${level.category === 'sandbox' ? '.is-sandbox' : ''}`);
  const session = new SimSession(level, app.content, { squad: loadSquad(app, level), onNotice: (m, k) => toast(m, k, 4000) });
  const sel: Selection = { mode: { kind: 'idle' }, hover: null };

  let pendingSeek: number | null = null;
  let layoutDirty = true;
  let cssW = 0;
  let cssH = 0;
  /** Space taken by the HUD above / below the map (measured, so small screens get a bigger map). */
  let padTop = 72;
  let padBottom = 186;
  let padLeft = SIDE_PAD;
  /** Top-left corner of the cost plate: the map may pass beside it but not under it. */
  let costBox = { x: 0, y: 0 };
  let clock = 0;
  let last = performance.now();
  let raf = 0;
  let shownStatus: Battle['status'] = 'running';
  let resultEl: HTMLElement | null = null;
  let resultTimer = 0;
  /** Result already written to the level records for this run (seeking back can end it again). */
  let recorded = false;
  /**
   * Something visible may have changed since the last canvas paint. While paused with no effects
   * playing, frames are skipped entirely unless input, a seek, a resize or an icon load dirties it.
   */
  let renderDirty = true;
  let renderedKey = '';

  const inspecting = () => sel.mode.kind !== 'idle' || sel.op !== undefined || sel.enemy !== undefined || sel.inspect !== undefined;

  const ctx: BattleCtx = {
    app,
    level,
    session,
    renderer,
    fx,
    canvas,
    root,
    overlay,
    sel,
    prefs,
    hint: (text, ms) => hud.flash(text, ms),
    inspecting,
    clearSelection() {
      sel.mode = { kind: 'idle' };
      sel.op = sel.enemy = sel.inspect = undefined;
    },
    seek(tick) {
      pendingSeek = tick;
    },
    restart(keepPlan) {
      session.restart(keepPlan);
      afterRebuild();
      if (!keepPlan) recorded = false;
      overlay.replaceChildren();
      hud.buildDeck(input.onCardDown);
      hud.intro();
    },
    exit() {
      if (level.id === EDITOR_LEVEL_ID) location.href = 'editor.html';
      else app.go(stageHash(level));
    },
    savePrefs: () => savePrefs(prefs),
    invalidateLayout() {
      layoutDirty = true;
    },
  };

  const hud = createHud(ctx);
  const panels = createPanels(ctx);
  const dock = createDock(ctx);
  const simbar = createSimBar(ctx);
  const input = createInput(ctx, { hud, panels, dock, simbar });

  root.append(
    canvas,
    h('div.hud.hud-tl', h('button.sqbtn', { title: '菜单 (Esc)', onclick: () => openMenu(ctx) }, imgEl('gi:hamburger-menu')), dock.button),
    dock.el,
    hud.top,
    simbar.controls,
    hud.bossBar,
    panels.opInfo,
    panels.enemyInfo,
    panels.ctrl,
    hud.hint,
    panels.hiddenChip,
    hud.bottom,
    simbar.timeline,
    overlay,
  );

  if (import.meta.env.DEV) {
    Object.defineProperty(window, '__battle', { get: () => session.battle, configurable: true });
    Object.assign(window, { __session: session, __renderer: renderer, __ctx: ctx });
  }

  // Layout only when the canvas or the HUD around it changes size (no per-frame layout reads):
  // ResizeObserver callbacks run after layout, so measuring there is free.
  const ro = new ResizeObserver(() => {
    measure();
    layoutDirty = true;
  });
  for (const el of [canvas, hud.bottom, simbar.timeline, simbar.controls, dock.el]) ro.observe(el);

  function measure(): void {
    const r = canvas.getBoundingClientRect();
    cssW = r.width;
    cssH = r.height;
    padTop = Math.ceil(simbar.controls.offsetTop + simbar.controls.offsetHeight + 4);
    padBottom = Math.ceil(r.bottom - hud.deck.getBoundingClientRect().top + 4);
    const cost = hud.cost.getBoundingClientRect();
    costBox = { x: cost.left - r.left, y: cost.top - r.top };
    // On phones the dock floats over the map; there is no room to push it aside.
    const push = dock.open && r.width >= 900;
    padLeft = push ? dock.el.offsetLeft + dock.el.offsetWidth + 14 : SIDE_PAD;
    root.style.setProperty('--dock-right', `${push ? padLeft : 0}px`);
    root.style.setProperty('--hud-bottom', `${padBottom}px`);
  }

  function doLayout(): void {
    if (!cssW || !cssH) measure();
    renderer.maxDpr = QUALITY_DPR[prefs.quality];
    renderer.ambient = prefs.quality !== 'low';
    const { grid } = session.battle;
    renderer.layoutTo(grid, cssW, cssH, [padTop, SIDE_PAD, padBottom, padLeft]);
    if (renderer.playableRight(grid) > costBox.x && renderer.playableBottom(grid) > costBox.y) {
      renderer.layoutTo(grid, cssW, cssH, [padTop, SIDE_PAD, cssH - costBox.y + 4, padLeft]);
    }
    layoutDirty = false;
    renderDirty = true;
  }

  /** The battle object was replaced (seek / restart): drop effects and stale selections. */
  function afterRebuild(): void {
    fx.clear();
    validateSelection();
    if (session.battle.status === 'running') {
      clearTimeout(resultTimer);
      resultEl?.remove();
      resultEl = null;
    }
    shownStatus = session.battle.status;
  }

  function validateSelection(): void {
    const b = session.battle;
    if (sel.op !== undefined && !b.operators.some((o) => o.uid === sel.op)) sel.op = undefined;
    if (sel.enemy !== undefined && !b.enemies.some((e) => e.uid === sel.enemy)) sel.enemy = undefined;
    if (sel.mode.kind !== 'idle' && b.canDeployIgnoringTile(sel.mode.opId)) sel.mode = { kind: 'idle' };
  }

  function checkStatus(): void {
    const b = session.battle;
    if (b.status === shownStatus) return;
    shownStatus = b.status;
    if (b.status === 'running') return;
    clearTimeout(resultTimer);
    resultTimer = window.setTimeout(() => {
      if (session.battle !== b || b.status === 'running') return;
      if (!recorded) {
        recorded = true;
        void app.source
          .addRecord(level.id, { won: b.status === 'won', stars: b.stars, time: b.time })
          .then(() => app.source.records())
          .then((r) => (app.records = r))
          .catch(() => {});
      }
      resultEl = showResult(ctx, simbar.exportPlan);
    }, 900);
  }

  const overlayState: Overlay = {};
  function overlayFor(): Overlay {
    const o = overlayState;
    o.selectedUid = sel.op;
    o.selectedEnemyUid = sel.enemy;
    o.focus = inspecting();
    o.hover = sel.mode.kind === 'idle' ? sel.hover : null;
    o.highlight = undefined;
    o.ghost = undefined;
    const m = sel.mode;
    if (m.kind === 'idle') return o;
    const def = session.battle.slots.find((s) => s.def.id === m.opId)!.def;
    if (m.kind === 'placing') {
      o.highlight = input.validCells(m.opId);
      if (m.cell) o.ghost = { def, x: m.cell.x, y: m.cell.y, dir: null, valid: session.battle.canDeploy(m.opId, m.cell.x, m.cell.y) === null };
    } else {
      o.ghost = { def, x: m.cell.x, y: m.cell.y, dir: m.dir, valid: true };
    }
    return o;
  }

  const zOf = (x: number, y: number) => renderer.zAt(session.battle.grid, x, y);
  const isBoss = (id: string) => app.content.enemies.get(id)?.level === 'boss';

  const frame = (now: number): void => {
    const real = Math.min(0.25, Math.max(0, (now - last) / 1000));
    last = now;
    if (pendingSeek !== null) {
      // Coalesced: dragging the timeline issues many seeks, only the latest per frame runs.
      const t = pendingSeek;
      pendingSeek = null;
      session.seek(t);
      afterRebuild();
    }
    const slow = inspecting();
    session.advance(real, slow);
    const events = session.drainEvents();
    if (events.length) {
      fx.consume(events, zOf, isBoss);
      hud.onEvents(events);
    }
    const running = !session.paused && session.battle.status === 'running';
    fx.update(running ? real * session.speed * (slow ? SLOW_MOTION : 1) : 0);
    if (!session.paused) clock += real;
    validateSelection();
    if (layoutDirty) doLayout();
    const b = session.battle;
    const key = `${session.generation}:${b.tickCount}`;
    // Effects only move while game time does, so a paused, untouched battle needs no repaint.
    if (running || renderDirty || key !== renderedKey) {
      renderer.render(b, session.alpha, overlayFor(), fx, clock);
      renderDirty = false;
      renderedKey = key;
    }
    hud.update();
    panels.update();
    dock.update();
    simbar.update();
    checkStatus();
    raf = requestAnimationFrame(frame);
  };

  // Battle buttons must not keep keyboard focus: Space / Enter are shortcuts here and would also
  // "click" whatever was clicked last.
  root.addEventListener('click', (e) => (e.target as Element).closest?.('button')?.blur());
  canvas.addEventListener('pointerdown', () => simbar.closeMenus());

  const markDirty = () => (renderDirty = true);
  for (const type of ['pointermove', 'pointerdown', 'pointerup', 'keydown'] as const) window.addEventListener(type, markDirty, { passive: true });
  const offImages = images.onReady(markDirty);

  // Leaving the app (or the tab) pauses the battle.
  const onHide = () => {
    if (document.hidden && session.battle.status === 'running') session.paused = true;
  };
  document.addEventListener('visibilitychange', onHide);
  keepScreenOn(true);

  hud.intro();
  raf = requestAnimationFrame(frame);

  return {
    el: root,
    back() {
      const veil = overlay.querySelector<HTMLElement>('.pause-veil');
      if (veil) veil.dispatchEvent(new PointerEvent('pointerdown'));
      else if (resultEl) ctx.exit();
      else if (inspecting()) ctx.clearSelection();
      else openMenu(ctx);
      return true;
    },
    destroy() {
      cancelAnimationFrame(raf);
      clearTimeout(resultTimer);
      ro.disconnect();
      input.destroy();
      offImages();
      document.removeEventListener('visibilitychange', onHide);
      keepScreenOn(false);
      for (const type of ['pointermove', 'pointerdown', 'pointerup', 'keydown'] as const) window.removeEventListener(type, markDirty);
    },
  };
}
