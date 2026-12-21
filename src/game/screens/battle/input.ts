import type { Cell } from '../../../core/grid';
import type { EnemyUnit, OperatorUnit } from '../../../core/units';
import type { Direction } from '../../../data/schema';
import { haptic } from '../../../platform';
import { ELEVATION } from '../../../render/view';
import type { Dock } from './dock';
import type { Hud } from './hud';
import type { Panels } from './panels';
import { openMenu } from './result';
import { setStyle, type BattleCtx, type Mode } from './shared';
import type { SimBar } from './simbar';

export interface Input {
  onCardDown(opId: string, e: PointerEvent): void;
  /** Valid tiles for the operator being placed (cached per tick). */
  validCells(opId: string): Cell[];
  destroy(): void;
}

const DIRS: Direction[] = ['right', 'down', 'left', 'up'];
const ARROWS: Record<string, Direction> = { ArrowRight: 'right', ArrowLeft: 'left', ArrowUp: 'up', ArrowDown: 'down' };
/** Drag distance (tiles) that counts as choosing a direction. */
const AIM_DEADZONE = 0.35;
/** Presses further than this from the aiming operator cancel the placement. */
const AIM_CANCEL = 2.8;
/** A drag released near (but not on) a valid tile snaps to it. In tiles. */
const SNAP_RADIUS = 0.8;

/**
 * Pointer and keyboard handling for the battle screen.
 *
 * Deploying: press a deck card and drag it onto a green tile (or click the card / press 1–9, then
 * click a tile), then swipe towards the attack direction and release. The tile under the pointer
 * snaps to the nearest valid one, so a drag that ends slightly off still lands.
 */
export function createInput(ctx: BattleCtx, parts: { hud: Hud; panels: Panels; dock: Dock; simbar: SimBar }): Input {
  const { session, renderer, canvas, sel } = ctx;
  const { hud, panels, dock, simbar } = parts;
  const cleanups: (() => void)[] = [];
  let lastPointerType = 'mouse';
  let validKey = '';
  let valid: Cell[] = [];
  let validSet = new Set<number>();

  const on = <K extends keyof WindowEventMap>(target: Window | HTMLElement, type: K, fn: (e: WindowEventMap[K]) => void, opts?: AddEventListenerOptions) => {
    target.addEventListener(type, fn as EventListener, opts);
    cleanups.push(() => target.removeEventListener(type, fn as EventListener, opts));
  };

  const grid = () => session.battle.grid;
  const cellKey = (c: Cell) => c.y * 1024 + c.x;

  function validCells(opId: string): Cell[] {
    const b = session.battle;
    const key = `${session.generation}:${b.tickCount}:${b.operators.length}:${opId}`;
    if (key === validKey) return valid;
    validKey = key;
    valid = [];
    for (let y = 0; y < b.grid.height; y++) for (let x = 0; x < b.grid.width; x++) if (b.canDeploy(opId, x, y) === null) valid.push({ x, y });
    validSet = new Set(valid.map(cellKey));
    return valid;
  }

  const isValid = (opId: string, c: Cell | null): c is Cell => {
    if (!c) return false;
    validCells(opId);
    return validSet.has(cellKey(c));
  };

  /** Canvas-relative CSS position; `inside` = over the map, not over a HUD element. */
  function cssPos(e: PointerEvent): { x: number; y: number; inside: boolean } {
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const target = e.target as Element | null;
    const overHud = target !== canvas && !!target?.closest?.('.hud, .op-ctrl, .dock, .pause-veil, .result');
    return { x, y, inside: !overHud && x >= 0 && y >= 0 && x <= r.width && y <= r.height };
  }

  /** Tile to place on: the one under the pointer if valid, else the nearest valid one within reach. */
  function placeCell(opId: string, pos: { x: number; y: number }): Cell | null {
    const exact = renderer.cellAt(pos.x, pos.y, grid());
    if (isValid(opId, exact)) return exact;
    let best: Cell | null = null;
    let bestD = SNAP_RADIUS;
    for (const c of validCells(opId)) {
      const p = renderer.view.groundPoint(pos.x, pos.y, ELEVATION[grid().tile(c.x, c.y)]);
      const d = Math.hypot(p.x - (c.x + 0.5), p.y - (c.y + 0.5));
      if (d < bestD) {
        best = c;
        bestD = d;
      }
    }
    return best ?? exact;
  }

  function startAiming(opId: string, cell: Cell, pressed: boolean): void {
    sel.mode = { kind: 'aiming', opId, cell, dir: defaultDir(cell), pressed, dist: 0 };
  }

  /** Face away from the nearest goal, towards incoming enemies. */
  function defaultDir(cell: Cell): Direction {
    const g = grid();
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
    const z = ELEVATION[grid().tile(cell.x, cell.y)];
    const p = renderer.view.groundPoint(pos.x, pos.y, z);
    return [p.x - (cell.x + 0.5), p.y - (cell.y + 0.5)];
  }

  function aimAt(m: Extract<Mode, { kind: 'aiming' }>, pos: { x: number; y: number }): void {
    const [dx, dy] = aimVector(m.cell, pos);
    m.dist = Math.hypot(dx, dy);
    if (m.dist < AIM_DEADZONE) return;
    m.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
  }

  function confirmDeploy(): void {
    const m = sel.mode;
    if (m.kind !== 'aiming') return;
    const reason = session.battle.canDeploy(m.opId, m.cell.x, m.cell.y);
    if (reason || !session.deploy(m.opId, m.cell.x, m.cell.y, m.dir)) {
      ctx.hint(reason ?? '无法部署');
      sel.mode = { kind: 'idle' };
      return;
    }
    if (lastPointerType === 'touch') haptic('confirm');
    sel.mode = { kind: 'idle' };
    sel.inspect = undefined;
  }

  /** Arm a deck card (click, key) or start dragging it (`dragging`). */
  function arm(opId: string, dragging: boolean): void {
    const b = session.battle;
    const slot = b.slots.find((s) => s.def.id === opId);
    if (!slot) return;
    // Already on the field: select the deployed operator instead.
    if (slot.unit) {
      sel.mode = { kind: 'idle' };
      sel.inspect = sel.enemy = undefined;
      sel.op = sel.op === slot.unit.uid ? undefined : slot.unit.uid;
      return;
    }
    if (sel.mode.kind !== 'idle' && sel.mode.opId === opId && !dragging) {
      ctx.clearSelection();
      return;
    }
    sel.op = sel.enemy = undefined;
    sel.inspect = opId;
    const reason = b.canDeployIgnoringTile(opId);
    if (reason) {
      sel.mode = { kind: 'idle' };
      ctx.hint(reason);
      if (lastPointerType === 'touch') haptic('reject');
      return;
    }
    sel.mode = { kind: 'placing', opId, cell: null, dragging };
    if (lastPointerType === 'touch') haptic('tick');
  }

  function onCardDown(opId: string, e: PointerEvent): void {
    e.preventDefault();
    lastPointerType = e.pointerType;
    // Touch pointers are implicitly captured by the element they start on, which would keep
    // reporting the card as the target for the whole drag. Release it so moves hit the map.
    (e.target as Element).releasePointerCapture?.(e.pointerId);
    // Pressing the armed card again disarms it.
    if (sel.mode.kind !== 'idle' && sel.mode.opId === opId) {
      ctx.clearSelection();
      return;
    }
    arm(opId, true);
  }

  /** Unit under a CSS point: the nearer of the operator on that tile and any enemy token. */
  function unitAt(pos: { x: number; y: number }): OperatorUnit | EnemyUnit | undefined {
    const b = session.battle;
    const cell = renderer.cellAt(pos.x, pos.y, b.grid);
    const op = cell ? b.operatorAt(cell.x, cell.y) : undefined;
    let best: OperatorUnit | EnemyUnit | undefined = op;
    let bestD = op ? Math.hypot(renderer.operatorScreen(b.grid, op).x - pos.x, renderer.operatorScreen(b.grid, op).y - pos.y) : Infinity;
    for (const e of b.enemies) {
      const s = renderer.enemyScreen(e, session.alpha);
      const d = Math.hypot(s.x - pos.x, s.y - pos.y);
      if (d < Math.max(14, s.r * 1.5) && d < bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  }

  on(canvas, 'pointerdown', (e) => {
    lastPointerType = e.pointerType;
    if (e.button === 2) return;
    canvas.setPointerCapture?.(e.pointerId);
    const pos = cssPos(e);
    const m = sel.mode;
    if (m.kind === 'placing') {
      const cell = placeCell(m.opId, pos);
      // Press on a tile and swipe straight away: the same gesture picks the direction.
      if (isValid(m.opId, cell)) startAiming(m.opId, cell, true);
      else ctx.clearSelection();
      return;
    }
    if (m.kind === 'aiming') {
      if (Math.hypot(...aimVector(m.cell, pos)) > AIM_CANCEL) ctx.clearSelection();
      else {
        m.pressed = true;
        aimAt(m, pos);
      }
      return;
    }
    sel.inspect = undefined;
    const u = unitAt(pos);
    if (u?.side === 'operator') {
      sel.op = u.uid === sel.op ? undefined : u.uid;
      sel.enemy = undefined;
    } else if (u?.side === 'enemy') {
      sel.enemy = u.uid === sel.enemy ? undefined : u.uid;
      sel.op = undefined;
    } else sel.op = sel.enemy = undefined;
  });

  on(window, 'pointermove', (e) => {
    const m = sel.mode;
    if (m.kind === 'idle') {
      // Hover feedback (mouse only; touch has no hover).
      if (e.pointerType !== 'mouse' || e.buttons) return;
      const pos = cssPos(e);
      sel.hover = pos.inside ? renderer.cellAt(pos.x, pos.y, grid()) : null;
      setStyle(canvas, 'cursor', pos.inside && unitAt(pos) ? 'pointer' : '');
      return;
    }
    const pos = cssPos(e);
    if (m.kind === 'placing') m.cell = pos.inside ? placeCell(m.opId, pos) : null;
    else if (m.pressed) aimAt(m, pos);
  });

  const release = (e: PointerEvent, cancelled: boolean) => {
    const m = sel.mode;
    const pos = cssPos(e);
    if (m.kind === 'placing' && m.dragging) {
      const cell = pos.inside && !cancelled ? placeCell(m.opId, pos) : null;
      if (isValid(m.opId, cell)) startAiming(m.opId, cell, false);
      // Released back on the deck (never reached the map): keep the card armed for a click.
      else if (!pos.inside || cancelled) m.dragging = false;
      else ctx.clearSelection();
    } else if (m.kind === 'aiming' && m.pressed) {
      m.pressed = false;
      if (!cancelled && m.dist > AIM_DEADZONE) confirmDeploy();
    }
  };
  on(window, 'pointerup', (e) => release(e, false));
  on(window, 'pointercancel', (e) => release(e, true));
  on(canvas, 'pointerleave', () => (sel.hover = null));
  on(canvas, 'contextmenu', (e) => {
    e.preventDefault();
    ctx.clearSelection();
  });

  on(window, 'keydown', (e) => {
    if ((e.target as HTMLElement).closest?.('input,textarea,select')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const m = sel.mode;
    const k = e.key;
    if (k === 'Tab') {
      e.preventDefault();
      ctx.prefs.panelsHidden = !ctx.prefs.panelsHidden;
      ctx.savePrefs();
      ctx.hint(ctx.prefs.panelsHidden ? '信息面板已隐藏（Tab 显示）' : '信息面板已显示（Tab 隐藏）');
    } else if (k === 'Escape') {
      if (ctx.inspecting()) ctx.clearSelection();
      else if (session.battle.status === 'running') openMenu(ctx);
    } else if (k === ' ') {
      e.preventDefault();
      simbar.togglePause();
    } else if (m.kind === 'aiming' && (ARROWS[k] || k === 'Enter' || k === 'q' || k === 'Q' || k === 'e' || k === 'E')) {
      e.preventDefault();
      if (ARROWS[k]) m.dir = ARROWS[k];
      else if (k === 'Enter') confirmDeploy();
      else m.dir = DIRS[(DIRS.indexOf(m.dir) + (k === 'e' || k === 'E' ? 1 : 3)) % 4];
    } else if (k === 'f' || k === 'F') simbar.toggleSpeed();
    else if (k === '-' || k === '_') simbar.nudgeSpeed(-1);
    else if (k === '=' || k === '+') simbar.nudgeSpeed(1);
    else if (k === '.') simbar.step(1);
    else if (k === '>') simbar.step(30);
    else if (k === ',') simbar.jump(-1 / 30);
    else if (k === '<') simbar.jump(-5);
    else if (k === 'Home') ctx.seek(0);
    else if (k === 'd' || k === 'D') dock.toggle();
    else if (/^[1-9]$/.test(k)) {
      const slot = session.battle.slots[Number(k) - 1];
      if (slot) arm(slot.def.id, false);
    } else if (sel.op !== undefined && (k === 's' || k === 'S')) panels.useSkill();
    else if (sel.op !== undefined && (k === 'r' || k === 'R')) panels.retreatSelected();
  });

  hud.buildDeck(onCardDown);
  return {
    onCardDown,
    validCells,
    destroy() {
      for (const c of cleanups) c();
    },
  };
}
