import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KIND_DIR } from './format';
import { loadContent, type ContentKind, type RawEntry } from './registry';

/** Load every content file under `<dir>/{operators,enemies,levels}` (Node-only counterpart of source.ts). */
export function loadContentFromDir(dir: string) {
  const entries: RawEntry[] = [];
  for (const [kind, sub] of Object.entries(KIND_DIR) as [ContentKind, string][]) {
    const folder = join(dir, sub);
    if (!existsSync(folder)) continue;
    for (const name of readdirSync(folder).sort()) {
      if (!name.endsWith('.json')) continue;
      entries.push({ source: `${dir}/${sub}/${name}`, kind, data: JSON.parse(readFileSync(join(folder, name), 'utf8')) });
    }
  }
  return loadContent(entries);
}
