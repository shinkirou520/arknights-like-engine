import { validateEffect } from '../core/effects';
import { Grid } from '../core/grid';
import { buildRoutePath } from '../core/pathfinding';
import { ContentPack, EnemyDef, formatZodError, LevelDef, OperatorDef, type TalentDef } from './schema';

export type ContentKind = 'operator' | 'enemy' | 'level';

export interface Content {
  operators: Map<string, OperatorDef>;
  enemies: Map<string, EnemyDef>;
  levels: Map<string, LevelDef>;
  /** Where each id came from, for error messages and the editor. */
  sources: Map<string, string>;
}

export interface RawEntry {
  /** File path or label, used in messages. */
  source: string;
  kind?: ContentKind | 'pack';
  data: unknown;
}

export interface LoadIssue {
  source: string;
  messages: string[];
}

export function emptyContent(): Content {
  return { operators: new Map(), enemies: new Map(), levels: new Map(), sources: new Map() };
}

/** Guess what a JSON blob is: explicit `kind` field first, then shape. */
export function detectKind(data: unknown): ContentKind | 'pack' | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const o = data as Record<string, unknown>;
  const ref = typeof o.$schema === 'string' ? o.$schema : '';
  for (const k of ['operator', 'enemy', 'level'] as const) if (ref.endsWith(`${k}.schema.json`)) return k;
  if (o.kind === 'operator' || o.kind === 'enemy' || o.kind === 'level') return o.kind;
  if ('tiles' in o) return 'level';
  if ('operators' in o || 'enemies' in o || 'levels' in o) return 'pack';
  if ('class' in o || 'range' in o) return 'operator';
  if ('speed' in o) return 'enemy';
  return null;
}

/** Folder name → kind, e.g. `/data/operators/x.json` → operator. */
export function kindFromPath(path: string): ContentKind | undefined {
  if (/\/operators\//.test(path)) return 'operator';
  if (/\/enemies\//.test(path)) return 'enemy';
  if (/\/levels\//.test(path)) return 'level';
  return undefined;
}

/**
 * Parse and register raw JSON entries. Later entries override earlier ones with the same id,
 * so custom content can replace built-ins.
 */
export function loadContent(entries: RawEntry[], content = emptyContent()): { content: Content; issues: LoadIssue[] } {
  const issues: LoadIssue[] = [];
  const report = (source: string, messages: string[]) => messages.length && issues.push({ source, messages });

  const flat: RawEntry[] = [];
  for (const e of entries) {
    const kind = e.kind ?? detectKind(e.data);
    if (kind === 'pack') {
      const r = ContentPack.safeParse(e.data);
      if (!r.success) {
        report(e.source, formatZodError(r.error));
        continue;
      }
      r.data.operators.forEach((d, i) => flat.push({ source: `${e.source}#operators[${i}]`, kind: 'operator', data: d }));
      r.data.enemies.forEach((d, i) => flat.push({ source: `${e.source}#enemies[${i}]`, kind: 'enemy', data: d }));
      r.data.levels.forEach((d, i) => flat.push({ source: `${e.source}#levels[${i}]`, kind: 'level', data: d }));
    } else if (!kind) {
      report(e.source, ['无法识别内容类型：请添加 "$schema"（如 "../schema/operator.schema.json"），或放到 data/operators|enemies|levels 目录']);
    } else {
      flat.push({ ...e, kind });
    }
  }

  for (const e of flat) {
    if (e.kind === 'operator') {
      const r = OperatorDef.safeParse(e.data);
      if (!r.success) {
        report(e.source, formatZodError(r.error));
        continue;
      }
      const effectErrors = [
        ...r.data.skills.flatMap((sk, j) => sk.effects.flatMap((spec, i) => validateEffect(spec, `skills.${j}.effects.${i}.`))),
        ...talentErrors(r.data.talents),
      ];
      if (effectErrors.length) {
        report(e.source, effectErrors);
        continue;
      }
      content.operators.set(r.data.id, r.data);
      content.sources.set(`operator:${r.data.id}`, e.source);
    } else if (e.kind === 'enemy') {
      const r = EnemyDef.safeParse(e.data);
      if (!r.success) {
        report(e.source, formatZodError(r.error));
        continue;
      }
      const effectErrors = [
        ...talentErrors(r.data.talents),
        ...r.data.phases.flatMap((ph, j) => [
          ...(ph.talents ? talentErrors(ph.talents).map((m) => `phases.${j}.${m}`) : []),
          ...ph.effects.flatMap((spec, i) => validateEffect(spec, `phases.${j}.effects.${i}.`)),
        ]),
      ];
      if (effectErrors.length) {
        report(e.source, effectErrors);
        continue;
      }
      content.enemies.set(r.data.id, r.data);
      content.sources.set(`enemy:${r.data.id}`, e.source);
    } else if (e.kind === 'level') {
      const r = LevelDef.safeParse(e.data);
      if (!r.success) {
        report(e.source, formatZodError(r.error));
        continue;
      }
      content.levels.set(r.data.id, r.data);
      content.sources.set(`level:${r.data.id}`, e.source);
    }
  }

  // Cross-reference checks need the whole registry, so they run last.
  for (const [id, level] of content.levels) {
    const problems = validateLevel(level, content);
    if (problems.length) {
      report(content.sources.get(`level:${id}`) ?? id, problems);
      content.levels.delete(id);
    }
  }
  return { content, issues };
}

function talentErrors(talents: TalentDef[]): string[] {
  return talents.flatMap((t, j) => t.effects.flatMap((spec, i) => validateEffect(spec, `talents.${j}.effects.${i}.`)));
}

/** Cross-checks a parsed level against the registry and its own map. Empty = playable. */
export function validateLevel(level: LevelDef, content: Pick<Content, 'operators' | 'enemies'>): string[] {
  const out: string[] = [];
  const grid = new Grid(level.tiles);
  for (const id of level.roster) if (!content.operators.has(id)) out.push(`roster: 未知干员 "${id}"`);

  const routeIds = new Set<string>();
  for (const r of level.routes) {
    if (routeIds.has(r.id)) out.push(`routes: 路线 id "${r.id}" 重复`);
    routeIds.add(r.id);
    let inBounds = true;
    r.checkpoints.forEach((c, i) => {
      if (!grid.inBounds(c.x, c.y)) {
        out.push(`routes.${r.id}.checkpoints.${i}: (${c.x},${c.y}) 超出地图范围`);
        inBounds = false;
      }
    });
    if (!inBounds) continue;
    const last = r.checkpoints[r.checkpoints.length - 1];
    if (grid.tile(last.x, last.y) !== 'G') out.push(`routes.${r.id}: 终点 (${last.x},${last.y}) 不是蓝门 (G)`);
    const usedByWalker = level.waves.some(
      (w) => w.route === r.id && content.enemies.get(w.enemy)?.motion !== 'fly',
    );
    if (r.motion === 'walk' && usedByWalker) {
      const res = buildRoutePath(grid, r.checkpoints, 'walk');
      if ('error' in res) {
        const { from, to } = res.error;
        out.push(`routes.${r.id}: (${from.x},${from.y}) → (${to.x},${to.y}) 之间没有可通行路径`);
      }
    }
  }

  level.waves.forEach((w, i) => {
    if (!content.enemies.has(w.enemy)) out.push(`waves.${i}: 未知敌人 "${w.enemy}"`);
    if (!routeIds.has(w.route)) out.push(`waves.${i}: 未知路线 "${w.route}"`);
  });
  return out;
}
