import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';

/**
 * Bundles game-icons.net artwork (CC BY 3.0) so the static build and the Android app need no
 * network for icons:
 *
 * - `virtual:game-icons` — the SVG bodies of every `gi:<name>` mentioned in src/ and data/, inlined
 *   into the bundle (about a hundred icons, available synchronously);
 * - `/game-icons.json` — the complete set, fetched only when custom content or the icon picker
 *   needs something else.
 */
const VIRTUAL = 'virtual:game-icons';
const FULL = 'game-icons.json';

interface IconSet {
  icons: Record<string, { body: string }>;
  aliases?: Record<string, { parent: string }>;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|json)$/.test(f)) out.push(p);
  }
  return out;
}

export function gameIcons(root: string): Plugin {
  let bodies: Record<string, string> | null = null;
  const all = (): Record<string, string> => {
    if (!bodies) {
      const set = createRequire(import.meta.url)('@iconify-json/game-icons/icons.json') as IconSet;
      bodies = Object.fromEntries(Object.entries(set.icons).map(([k, v]) => [k, v.body]));
      for (const [k, a] of Object.entries(set.aliases ?? {})) if (bodies[a.parent]) bodies[k] = bodies[a.parent];
    }
    return bodies;
  };
  const used = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const file of [...walk(resolve(root, 'src')), ...walk(resolve(root, 'data'))]) {
      for (const m of readFileSync(file, 'utf8').matchAll(/gi:([a-z0-9-]+)/g)) if (all()[m[1]]) out[m[1]] = all()[m[1]];
    }
    return out;
  };
  return {
    name: 'game-icons',
    resolveId: (id) => (id === VIRTUAL ? `\0${VIRTUAL}` : null),
    load: (id) => (id === `\0${VIRTUAL}` ? `export default ${JSON.stringify(used())}` : null),
    configureServer(server) {
      server.middlewares.use(`/${FULL}`, (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(all()));
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: FULL, source: JSON.stringify(all()) });
    },
  };
}
