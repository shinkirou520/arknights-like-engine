import { effectSchema } from '../core/effects';
import type { ContentKind } from './registry';
import { EnemyDef, LevelDef, OperatorDef, type EffectSpec, type TalentDef } from './schema';

/**
 * Canonical on-disk format for content files (see the「数据规范」section of the manual):
 * - `$schema` first, then fields in schema order, every non-optional field written out (defaults included),
 * - effects normalised the same way (all parameters, in each effect's own order, recursively),
 * - 2-space indentation; short flat arrays/objects stay on one line (≤ 120 columns); `tiles` one row per line.
 * Everything that writes content (server, editor, AI assistant, `npm run data:format`) goes through here.
 */

export const KIND_DIR: Record<ContentKind, string> = { operator: 'operators', enemy: 'enemies', level: 'levels' };
export const SCHEMA_FILE: Record<ContentKind, string> = { operator: 'operator.schema.json', enemy: 'enemy.schema.json', level: 'level.schema.json' };
/** `$schema` value as seen from data/<kind-dir>/<id>.json. */
export const SCHEMA_REF: Record<ContentKind, string> = {
  operator: `../schema/${SCHEMA_FILE.operator}`,
  enemy: `../schema/${SCHEMA_FILE.enemy}`,
  level: `../schema/${SCHEMA_FILE.level}`,
};

const LINE_WIDTH = 120;
/** Arrays that are always one element per line. */
const MULTILINE_KEYS = new Set(['tiles']);

function canonEffects(list: EffectSpec[]): EffectSpec[] {
  return list.map((e) => {
    const schema = effectSchema(e.type);
    const out = (schema ? schema.parse(e) : { ...e }) as EffectSpec & { effects?: EffectSpec[] };
    if (Array.isArray(out.effects)) out.effects = canonEffects(out.effects);
    return out;
  });
}

const canonTalents = (list: TalentDef[]) => list.map((t) => ({ ...t, effects: canonEffects(t.effects) }));

/** Parse (applying defaults and schema order) and normalise nested effects. Throws on invalid data. */
export function canonicalize(kind: ContentKind, data: unknown): Record<string, unknown> {
  const input = { ...(data as Record<string, unknown>) };
  delete input.$schema;
  let body: Record<string, unknown>;
  if (kind === 'operator') {
    const d = OperatorDef.parse(input);
    body = { ...d, talents: canonTalents(d.talents), skills: d.skills.map((s) => ({ ...s, effects: canonEffects(s.effects) })) };
  } else if (kind === 'enemy') {
    const d = EnemyDef.parse(input);
    body = {
      ...d,
      talents: canonTalents(d.talents),
      phases: d.phases.map((p) => ({ ...p, ...(p.talents ? { talents: canonTalents(p.talents) } : {}), effects: canonEffects(p.effects) })),
    };
  } else {
    body = { ...LevelDef.parse(input) };
  }
  delete body.$schema;
  return { $schema: SCHEMA_REF[kind], ...body };
}

// ---------------------------------------------------------------------------
// Printer
// ---------------------------------------------------------------------------

const isPrimitive = (v: unknown) => v === null || typeof v !== 'object';
/** Values that may sit inside a one-line array/object. */
const isFlat = (v: unknown): boolean =>
  isPrimitive(v) ||
  (Array.isArray(v) && v.every(isPrimitive)) ||
  (!Array.isArray(v) && typeof v === 'object' && Object.keys(v as object).length === 0);

function inline(v: unknown): string {
  if (isPrimitive(v)) return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(inline).join(', ')}]`;
  const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
  return entries.length ? `{ ${entries.map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`).join(', ')} }` : '{}';
}

function print(v: unknown, indent: number, prefix: number, key?: string): string {
  if (isPrimitive(v)) return JSON.stringify(v);
  const pad = '  '.repeat(indent + 1);
  const end = '  '.repeat(indent);
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    const one = inline(v);
    if (!MULTILINE_KEYS.has(key ?? '') && v.every(isFlat) && prefix + one.length <= LINE_WIDTH) return one;
    return `[\n${v.map((x) => pad + print(x, indent + 1, pad.length)).join(',\n')}\n${end}]`;
  }
  const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
  if (!entries.length) return '{}';
  if (indent > 0 && entries.every(([, x]) => isFlat(x))) {
    const one = inline(v);
    if (prefix + one.length <= LINE_WIDTH) return one;
  }
  return `{\n${entries
    .map(([k, x]) => {
      const head = `${pad}${JSON.stringify(k)}: `;
      return head + print(x, indent + 1, head.length, k);
    })
    .join(',\n')}\n${end}}`;
}

export function printJson(value: unknown): string {
  return `${print(value, 0, 0)}\n`;
}

/** Canonical file text for a content object. Throws on invalid data. */
export function formatContent(kind: ContentKind, data: unknown): string {
  return printJson(canonicalize(kind, data));
}

export function contentFileName(id: string): string {
  return `${id}.json`;
}
