import bundled from 'virtual:game-icons';

/**
 * Offline game-icons for the static build and the Android app: tinted SVGs as data URLs, from the
 * icons bundled at build time plus, on demand, the complete set.
 */
let full: Record<string, string> | null = null;
let loading: Promise<Record<string, string>> | null = null;
const urls = new Map<string, string>();

const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})$/;

function loadFull(): Promise<Record<string, string>> {
  loading ??= fetch('/game-icons.json')
    .then((r) => (r.ok ? (r.json() as Promise<Record<string, string>>) : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((j) => (full = j))
    .catch((err) => {
      loading = null;
      throw err;
    });
  return loading;
}

/** Make every `gi:` icon mentioned in `text` available to `localIconUrl`. */
export async function ensureIcons(text: string): Promise<void> {
  if (full) return;
  for (const m of text.matchAll(/gi:([a-z0-9-]+)/g)) {
    if (!bundled[m[1]]) {
      await loadFull().catch(() => {});
      return;
    }
  }
}

export function localIconUrl(name: string, color: string): string {
  const key = `${name}|${color}`;
  let url = urls.get(key);
  if (url) return url;
  const body = bundled[name] ?? full?.[name];
  const fill = COLOR_RE.test(color) ? color : '#ffffff';
  // Unknown names draw nothing instead of a broken image.
  const inner = body ? body.replaceAll('currentColor', fill) : '';
  url = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">${inner}</svg>`)}`;
  if (body) {
    if (urls.size > 3000) urls.clear();
    urls.set(key, url);
  }
  return url;
}

/** Names containing every search term, shortest first. */
export async function searchLocalIcons(q: string, limit = 160): Promise<string[]> {
  const names = Object.keys(await loadFull());
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = terms.length ? names.filter((n) => terms.every((t) => n.includes(t))) : names;
  return hits.sort((a, b) => (terms.length ? a.length - b.length : 0) || a.localeCompare(b)).slice(0, limit);
}
