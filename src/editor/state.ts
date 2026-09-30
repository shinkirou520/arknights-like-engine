import { validateLevel, type Content } from '../data/registry';
import { formatContent } from '../data/format';
import { formatZodError, LevelDef, type TileChar } from '../data/schema';

export interface DraftCheckpoint {
  x: number;
  y: number;
  wait: number;
}

export interface DraftRoute {
  id: string;
  motion: 'walk' | 'fly';
  checkpoints: DraftCheckpoint[];
}

export interface DraftWave {
  time: number;
  enemy: string;
  route: string;
  count: number;
  interval: number;
}

/** Editable level: every field present, plain JSON so it can be autosaved. */
export interface Draft {
  id: string;
  name: string;
  description: string;
  tiles: string[];
  lifePoints: number;
  initialCost: number;
  costRegen: number;
  maxCost: number;
  deployLimit: number;
  squadSize: number;
  category: 'main' | 'sandbox';
  seed: number;
  roster: string[];
  routes: DraftRoute[];
  waves: DraftWave[];
}

const DRAFT_KEY = 'ak.editorDraft';
export const MAX_SIZE = 40;

export function newDraft(width = 12, height = 7, firstEnemy = 'soldier'): Draft {
  const mid = Math.floor(height / 2);
  const tiles = Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_, x) => {
      if (y === mid) return x === 0 ? 'S' : x === width - 1 ? 'G' : '.';
      if (y === mid - 1 || y === mid + 1) return x === 0 || x === width - 1 ? '#' : '^';
      return '#';
    }).join(''),
  );
  return {
    id: 'custom-1',
    name: '自定义关卡',
    description: '',
    tiles,
    lifePoints: 3,
    initialCost: 10,
    costRegen: 1,
    maxCost: 99,
    deployLimit: 8,
    squadSize: 12,
    category: 'main',
    seed: 1,
    roster: [],
    routes: [{ id: 'r1', motion: 'walk', checkpoints: [{ x: 0, y: mid, wait: 0 }, { x: width - 1, y: mid, wait: 0 }] }],
    waves: [{ time: 5, enemy: firstEnemy, route: 'r1', count: 5, interval: 2 }],
  };
}

export function fromLevel(level: LevelDef): Draft {
  return JSON.parse(
    JSON.stringify({
      id: level.id,
      name: level.name,
      description: level.description,
      tiles: level.tiles,
      lifePoints: level.lifePoints,
      initialCost: level.initialCost,
      costRegen: level.costRegen,
      maxCost: level.maxCost,
      deployLimit: level.deployLimit,
      squadSize: level.squadSize,
      category: level.category,
      seed: level.seed,
      roster: level.roster,
      routes: level.routes,
      waves: level.waves,
    }),
  );
}

/** Plain level object from the draft (may be invalid while editing). */
export function draftToLevel(d: Draft): Record<string, unknown> {
  return {
    id: d.id,
    name: d.name,
    description: d.description,
    category: d.category ?? 'main',
    tiles: d.tiles,
    lifePoints: d.lifePoints,
    initialCost: d.initialCost,
    costRegen: d.costRegen,
    maxCost: d.maxCost,
    deployLimit: d.deployLimit,
    squadSize: d.squadSize ?? 12,
    roster: d.roster,
    seed: d.seed,
    routes: d.routes,
    waves: d.waves,
  };
}

/** File text: the canonical format when the draft is valid, otherwise a plain dump to keep work. */
export function toJson(d: Draft): string {
  try {
    return formatContent('level', draftToLevel(d)).trimEnd();
  } catch {
    return JSON.stringify(draftToLevel(d), null, 2);
  }
}

export function validateDraft(d: Draft, content: Content): { level: LevelDef | null; errors: string[] } {
  const r = LevelDef.safeParse(draftToLevel(d));
  if (!r.success) return { level: null, errors: formatZodError(r.error) };
  const errors = validateLevel(r.data, content);
  return { level: errors.length ? null : r.data, errors };
}

export function setTile(d: Draft, x: number, y: number, ch: TileChar): boolean {
  const row = d.tiles[y];
  if (!row || x < 0 || x >= row.length || row[x] === ch) return false;
  d.tiles[y] = row.slice(0, x) + ch + row.slice(x + 1);
  return true;
}

/** Resize keeping the top-left content; new tiles are walls. Checkpoints outside are clamped. */
export function resize(d: Draft, width: number, height: number): void {
  width = Math.max(2, Math.min(MAX_SIZE, Math.round(width)));
  height = Math.max(1, Math.min(MAX_SIZE, Math.round(height)));
  d.tiles = Array.from({ length: height }, (_, y) => {
    const row = d.tiles[y] ?? '';
    return (row + '#'.repeat(width)).slice(0, width);
  });
  for (const r of d.routes) {
    for (const c of r.checkpoints) {
      c.x = Math.min(c.x, width - 1);
      c.y = Math.min(c.y, height - 1);
    }
  }
}

export function uniqueRouteId(d: Draft): string {
  let i = d.routes.length + 1;
  while (d.routes.some((r) => r.id === `r${i}`)) i++;
  return `r${i}`;
}

export function loadDraft(): Draft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

export function saveDraft(d: Draft): void {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
  } catch {
    // Autosave is a convenience; the editor keeps working without it.
  }
}
