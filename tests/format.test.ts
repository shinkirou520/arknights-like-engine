import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalize, contentFileName, formatContent, KIND_DIR, printJson, SCHEMA_FILE, SCHEMA_REF } from '../src/data/format';
import { detectKind, loadContent, type ContentKind, type RawEntry } from '../src/data/registry';
import { dataSpecMarkdown, LEVEL_SAMPLE, SAMPLES } from '../src/manual/manual';
import { buildSchemas } from '../src/data/json-schema';

const files = (Object.entries(KIND_DIR) as [ContentKind, string][]).flatMap(([kind, dir]) =>
  readdirSync(join('data', dir))
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ kind, path: join('data', dir, f), file: f })),
);

/** Built-in operators and enemies as raw entries (levels reference them). */
const content0 = (): RawEntry[] =>
  files.filter((f) => f.kind !== 'level').map((f) => ({ source: f.path, kind: f.kind, data: JSON.parse(readFileSync(f.path, 'utf8')) }));

describe('data spec', () => {
  it.each(files.map((f) => [f.path, f] as const))('%s is canonical and named after its id', (_, f) => {
    const text = readFileSync(f.path, 'utf8');
    const data = JSON.parse(text);
    expect(f.file).toBe(contentFileName(data.id));
    expect(data.$schema).toBe(SCHEMA_REF[f.kind]);
    expect(detectKind(data)).toBe(f.kind);
    // Run `npm run data:format` if this fails.
    expect(text).toBe(formatContent(f.kind, data));
  });

  it('JSON Schemas and SPEC.md are up to date', () => {
    const schemas = buildSchemas();
    for (const kind of Object.keys(SCHEMA_FILE) as ContentKind[]) {
      expect(readFileSync(join('data/schema', SCHEMA_FILE[kind]), 'utf8')).toBe(printJson(schemas[kind]));
    }
    expect(readFileSync('data/SPEC.md', 'utf8')).toContain(dataSpecMarkdown().trim());
  });

  it('formatting is idempotent and keeps meaning', () => {
    for (const f of files) {
      const once = canonicalize(f.kind, JSON.parse(readFileSync(f.path, 'utf8')));
      expect(canonicalize(f.kind, once)).toEqual(once);
    }
  });

  it('fills defaults, orders keys and normalises nested effects', () => {
    const text = formatContent('enemy', {
      speed: 1,
      atk: 10,
      hp: 100,
      name: '测试',
      id: 'probe',
      talents: [{ name: 't', effects: [{ type: 'onDeath', effects: [{ amount: 5, type: 'damage' }] }] }],
    });
    const data = JSON.parse(text);
    expect(Object.keys(data).slice(0, 4)).toEqual(['$schema', 'id', 'name', 'description']);
    expect(data.blockCost).toBe(1);
    expect(data.unblockable).toBe(false);
    const inner = data.talents[0].effects[0].effects[0];
    expect(Object.keys(inner)).toEqual(['type', 'atkRatio', 'amount', 'target', 'excludeTarget']);
    // Short flat values stay on one line, nested effects last.
    expect(text).toContain('{ "type": "damage", "atkRatio": 1, "amount": 5, "target": "enemiesInRange", "excludeTarget": false }');
    expect(Object.keys(data.talents[0].effects[0]).at(-1)).toBe('effects');
  });

  it('writes tiles one row per line', () => {
    const text = formatContent('level', {
      id: 'tiny',
      name: 'tiny',
      tiles: ['S.G'],
      routes: [{ id: 'r', checkpoints: [{ x: 0, y: 0 }, { x: 2, y: 0 }] }],
      waves: [{ time: 0, enemy: 'soldier', route: 'r' }],
    });
    expect(text).toContain('"tiles": [\n    "S.G"\n  ]');
    expect(text).toContain('{ "x": 0, "y": 0, "wait": 0 }');
  });
});

describe('manual samples', () => {
  it('the operator, enemy and level examples in the manual are valid content', () => {
    const { issues, content: c } = loadContent([
      ...content0(),
      { source: 'op', kind: 'operator', data: SAMPLES.operator },
      { source: 'en', kind: 'enemy', data: SAMPLES.enemy },
      { source: 'lv', kind: 'level', data: LEVEL_SAMPLE },
    ]);
    expect(issues).toEqual([]);
    expect(c.levels.has('fork-road')).toBe(true);
  });
});
