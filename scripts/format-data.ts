/**
 * Bring every content file to the canonical format and regenerate the JSON Schemas + data/SPEC.md.
 *   npm run data:format          rewrite files
 *   npm run data:format -- --check   only report files that are not canonical (exit 1 if any)
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contentFileName, formatContent, KIND_DIR, printJson, SCHEMA_FILE } from '../src/data/format';
import { buildSchemas } from '../src/data/json-schema';
import { loadContentFromDir } from '../src/data/node';
import type { ContentKind } from '../src/data/registry';
import { dataSpecMarkdown } from '../src/manual/manual';

const DATA = 'data';
const check = process.argv.includes('--check');

function writeIfChanged(path: string, text: string, changed: string[]): void {
  const old = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (old === text) return;
  changed.push(path);
  if (!check) writeFileSync(path, text);
}

function main(): void {
  const { issues } = loadContentFromDir(DATA);
  if (issues.length) {
    for (const i of issues) console.error(`✗ ${i.source}\n  ${i.messages.join('\n  ')}`);
    console.error('\n存在无法加载的内容，先修正上述错误再格式化。');
    process.exit(1);
  }
  const changed: string[] = [];
  const removed: string[] = [];
  for (const [kind, dir] of Object.entries(KIND_DIR) as [ContentKind, string][]) {
    for (const file of readdirSync(join(DATA, dir)).sort()) {
      if (!file.endsWith('.json')) continue;
      const path = join(DATA, dir, file);
      const data = JSON.parse(readFileSync(path, 'utf8'));
      const target = join(DATA, dir, contentFileName(data.id));
      writeIfChanged(target, formatContent(kind, data), changed);
      if (target !== path) {
        removed.push(path);
        if (!check) unlinkSync(path);
      }
    }
  }
  mkdirSync(join(DATA, 'schema'), { recursive: true });
  const schemas = buildSchemas();
  for (const kind of Object.keys(SCHEMA_FILE) as ContentKind[]) {
    writeIfChanged(join(DATA, 'schema', SCHEMA_FILE[kind]), printJson(schemas[kind]), changed);
  }
  writeIfChanged(join(DATA, 'SPEC.md'), `<!-- 由 npm run data:format 根据代码生成，请勿手动修改。 -->\n${dataSpecMarkdown().trim()}\n`, changed);

  for (const p of changed) console.log(`${check ? '需要格式化' : '已更新'} ${p}`);
  for (const p of removed) console.log(`${check ? '文件名与 id 不一致' : '已重命名'} ${p}`);
  if (!changed.length && !removed.length) console.log('所有数据已符合规范。');
  if (check && (changed.length || removed.length)) process.exit(1);
}

main();
