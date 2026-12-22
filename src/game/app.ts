import type { SquadMember } from '../core/battle';
import type { Content, LoadIssue, RawEntry } from '../data/registry';
import type { LevelDef } from '../data/schema';
import { readStorage, writeStorage, type DataSource, type LevelRecord } from '../data/source';
import { CLASS_ORDER } from './components';

export interface Screen {
  el: HTMLElement;
  destroy?(): void;
  /** System back gesture / button; return true when handled. */
  back?(): boolean;
}

export interface App {
  source: DataSource;
  content: Content;
  issues: LoadIssue[];
  entries: RawEntry[];
  records: Record<string, LevelRecord>;
  reload(): Promise<void>;
  go(hash: string): void;
}

/** Operators a level lets you bring (its roster, or everything). */
export function availableOperators(app: App, level: LevelDef) {
  const ids = level.roster.length ? level.roster : [...app.content.operators.keys()];
  return ids
    .map((id) => app.content.operators.get(id))
    .filter((d): d is NonNullable<typeof d> => !!d)
    .sort((a, b) => CLASS_ORDER.indexOf(a.class) - CLASS_ORDER.indexOf(b.class) || b.rarity - a.rarity || a.cost - b.cost);
}

const squadKey = (levelId: string) => `ak.squad.${levelId}`;

/** Where a level lives in the menus: the main-line stage map or the sandbox list. */
export function stageHash(level: LevelDef): string {
  return `#/${level.category === 'sandbox' ? 'sandbox' : 'stage'}/${encodeURIComponent(level.id)}`;
}

/** Saved squad for a level, cleaned of operators that no longer exist; defaults to the first squadSize available. */
export function loadSquad(app: App, level: LevelDef): SquadMember[] {
  const avail = new Map(availableOperators(app, level).map((d) => [d.id, d]));
  const saved = readStorage<SquadMember[] | null>(squadKey(level.id), null);
  if (saved) {
    const ok = saved.filter((m) => avail.has(m.id)).slice(0, level.squadSize);
    if (ok.length) return ok;
  }
  return [...avail.values()].slice(0, level.squadSize).map((d) => ({ id: d.id, skill: 0 }));
}

export function saveSquad(level: LevelDef, squad: SquadMember[]): void {
  writeStorage(squadKey(level.id), squad);
}
