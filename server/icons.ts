import { createRequire } from 'node:module';

/**
 * game-icons.net icon set (CC BY 3.0, Lorc, Delapouite & contributors), served locally so the game
 * works offline. URLs mirror the Iconify API: /api/icons/game-icons/<name>.svg?color=%23fff
 */
interface IconSet {
  icons: Record<string, { body: string; width?: number; height?: number }>;
  aliases?: Record<string, { parent: string }>;
  width?: number;
  height?: number;
}

let set: IconSet | null = null;
let names: string[] = [];

function load(): IconSet {
  if (!set) {
    const require = createRequire(import.meta.url);
    set = require('@iconify-json/game-icons/icons.json') as IconSet;
    names = Object.keys(set.icons).sort();
  }
  return set;
}

const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})$/;
const svgCache = new Map<string, string>();

export function iconSvg(name: string, color = 'currentColor'): string | null {
  const s = load();
  const real = s.icons[name] ? name : s.aliases?.[name]?.parent;
  const icon = real ? s.icons[real] : undefined;
  if (!icon) return null;
  const fill = COLOR_RE.test(color) ? color : 'currentColor';
  const key = `${name}|${fill}`;
  let svg = svgCache.get(key);
  if (!svg) {
    const w = icon.width ?? s.width ?? 512;
    const h = icon.height ?? s.height ?? 512;
    svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${icon.body.replaceAll('currentColor', fill)}</svg>`;
    if (svgCache.size > 2000) svgCache.clear();
    svgCache.set(key, svg);
  }
  return svg;
}

/** Names containing every whitespace-separated term, shortest first. */
export function searchIcons(q: string, limit = 80): { total: number; names: string[] } {
  load();
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = terms.length ? names.filter((n) => terms.every((t) => n.includes(t))) : names;
  const sorted = terms.length ? [...hits].sort((a, b) => a.length - b.length || a.localeCompare(b)) : hits;
  return { total: hits.length, names: sorted.slice(0, limit) };
}
