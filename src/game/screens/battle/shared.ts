import type { Cell } from '../../../core/grid';
import type { Direction, LevelDef } from '../../../data/schema';
import { readStorage, writeStorage } from '../../../data/source';
import type { Fx } from '../../../render/fx';
import type { Renderer } from '../../../render/renderer';
import type { SimSession } from '../../../sim/session';
import type { App } from '../../app';

export type Mode =
  | { kind: 'idle' }
  /** Choosing a tile. `dragging` = the card is being dragged (vs. armed by a click / key). */
  | { kind: 'placing'; opId: string; cell: Cell | null; dragging: boolean }
  /** Tile chosen; choosing a facing. `pressed` = a swipe/click is in progress. */
  | { kind: 'aiming'; opId: string; cell: Cell; dir: Direction; pressed: boolean; dist: number };

export interface Selection {
  mode: Mode;
  /** Selected deployed operator (uid). */
  op?: number;
  /** Selected enemy (uid). */
  enemy?: number;
  /** Deck card being inspected (operator not on the field). */
  inspect?: string;
  /** Tile under the mouse (hover feedback; never set for touch). */
  hover: Cell | null;
}

export type Quality = 'high' | 'medium' | 'low';
export const QUALITY_DPR: Record<Quality, number> = { high: 2, medium: 1.5, low: 1 };
export const QUALITY_NAME: Record<Quality, string> = { high: '高', medium: '中', low: '低' };

export interface Prefs {
  /** Tab hides the unit info panels so they don't cover the map. */
  panelsHidden: boolean;
  /** Left dock (sandbox tools / statistics / command log) open, per level category. */
  dockOpen: { main: boolean; sandbox: boolean };
  dockTab: 'tools' | 'stats' | 'log';
  quality: Quality;
}

const PREFS_KEY = 'ak.sim.prefs';
const DEFAULT_PREFS: Prefs = { panelsHidden: false, dockOpen: { main: false, sandbox: true }, dockTab: 'tools', quality: 'high' };

export function loadPrefs(): Prefs {
  const p = readStorage<Partial<Prefs>>(PREFS_KEY, {});
  // Older builds stored the panel preference on its own.
  const legacy = readStorage<unknown>('ak.hideInfoPanels', null);
  return {
    ...DEFAULT_PREFS,
    ...p,
    panelsHidden: p.panelsHidden ?? String(legacy) === '1',
    dockOpen: { ...DEFAULT_PREFS.dockOpen, ...p.dockOpen },
  };
}

export function savePrefs(p: Prefs): void {
  writeStorage(PREFS_KEY, p);
}

/** Everything the battle screen's parts share. */
export interface BattleCtx {
  app: App;
  level: LevelDef;
  session: SimSession;
  renderer: Renderer;
  fx: Fx;
  canvas: HTMLCanvasElement;
  root: HTMLElement;
  /** Banners, menus and the result screen go here. */
  overlay: HTMLElement;
  sel: Selection;
  prefs: Prefs;
  /** Short message in the hint strip above the deck. */
  hint(text: string, ms?: number): void;
  /** Bullet-time: the player is aiming or inspecting. */
  inspecting(): boolean;
  clearSelection(): void;
  /** Jump the timeline (applied at the start of the next frame, coalescing drags). */
  seek(tick: number): void;
  /** Restart the battle; `keepPlan` replays the recorded commands. */
  restart(keepPlan: boolean): void;
  exit(): void;
  savePrefs(): void;
  /** Layout needs recomputing (dock toggled, quality changed…). */
  invalidateLayout(): void;
}

// ---------------------------------------------------------------------------
// Write-on-change DOM helpers. The HUD updates every frame; writing identical values still
// invalidates style / layout in most browsers, so every per-frame write goes through these.
// ---------------------------------------------------------------------------

const texts = new WeakMap<Node, string>();
export function setText(el: Node, v: string): void {
  if (texts.get(el) === v) return;
  texts.set(el, v);
  el.textContent = v;
}

export function setClass(el: Element, cls: string, on: boolean): void {
  if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
}

export function setHidden(el: HTMLElement, hidden: boolean): void {
  if (el.hidden !== hidden) el.hidden = hidden;
}

const styles = new WeakMap<HTMLElement, Map<string, string>>();
export function setStyle(el: HTMLElement, prop: string, v: string): void {
  let m = styles.get(el);
  if (!m) styles.set(el, (m = new Map()));
  if (m.get(prop) === v) return;
  m.set(prop, v);
  el.style.setProperty(prop, v);
}

const attrs = new WeakMap<Element, Map<string, string>>();
export function setAttr(el: Element, name: string, v: string): void {
  let m = attrs.get(el);
  if (!m) attrs.set(el, (m = new Map()));
  if (m.get(name) === v) return;
  m.set(name, v);
  el.setAttribute(name, v);
}

/** mm:ss.s */
export function clockText(seconds: number): string {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${String(m).padStart(2, '0')}:${r.toFixed(1).padStart(4, '0')}`;
}

/** Download a JSON value as a file. */
export function downloadJson(name: string, data: unknown): void {
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function dateStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
