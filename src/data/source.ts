import { isApp } from '../platform';
import { canonicalize } from './format';
import { ensureIcons, localIconUrl, searchLocalIcons } from './local-icons';
import { kindFromPath, loadContent, type Content, type ContentKind, type LoadIssue, type RawEntry } from './registry';

/**
 * Where content, images and records live. With the bundled server (`npm run dev` / `npm start`)
 * everything is saved to `data/`; as a static site it falls back to the bundled data plus
 * browser storage, and icons come from the bundled set (no network needed).
 */
export interface LevelRecord {
  stars: number;
  bestTime: number | null;
  clears: number;
  attempts: number;
}

export type SaveResult = { ok: true } | { ok: false; errors: string[] };

export interface DataSource {
  readonly mode: 'server' | 'local';
  load(): Promise<{ content: Content; issues: LoadIssue[]; entries: RawEntry[] }>;
  save(kind: ContentKind, data: { id: string }): Promise<SaveResult>;
  remove(kind: ContentKind, id: string): Promise<void>;
  /** Store an image and return a URL usable as an icon/portrait. */
  uploadImage(file: Blob): Promise<string>;
  records(): Promise<Record<string, LevelRecord>>;
  addRecord(levelId: string, result: { won: boolean; stars: number; time: number }): Promise<void>;
  iconUrl(name: string, color: string): string;
  searchIcons(q: string): Promise<string[]>;
  snapshots(): Promise<SnapshotList>;
  /** Throws SnapshotFullError when all slots are taken and `replaceOldest` is false. */
  createSnapshot(name: string, replaceOldest: boolean): Promise<SnapshotMeta>;
  /** Replace all content (and squads) with the snapshot; the current state becomes the undo backup. */
  restoreSnapshot(id: string): Promise<void>;
  undoRestore(): Promise<void>;
  deleteSnapshot(id: string): Promise<void>;
  renameSnapshot(id: string, name: string): Promise<void>;
}

export interface SnapshotMeta {
  id: string;
  name: string;
  createdAt: string;
  counts: Record<ContentKind, number>;
  assets: number;
  bytes: number;
}

export interface SnapshotList {
  snapshots: SnapshotMeta[];
  /** State saved automatically right before the last restore (does not use a slot). */
  backup: SnapshotMeta | null;
  max: number;
}

export class SnapshotFullError extends Error {}

export const MAX_SNAPSHOTS = 5;
const SNAPSHOTS_KEY = 'ak.snapshots';
const SNAPSHOT_BACKUP_KEY = 'ak.snapshotBackup';

/** Browser-side configuration included in snapshots: saved squads per level. */
export function clientState(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (k.startsWith('ak.squad.')) out[k] = JSON.parse(localStorage.getItem(k)!);
    }
  } catch {
    // Storage unavailable: snapshots then only cover content.
  }
  return out;
}

export function applyClientState(state: Record<string, unknown>): void {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('ak.squad.')) localStorage.removeItem(k);
    for (const [k, v] of Object.entries(state)) if (k.startsWith('ak.squad.')) localStorage.setItem(k, JSON.stringify(v));
  } catch {
    // Ignore: content restore still succeeded.
  }
}

export const EDITOR_LEVEL_KEY = 'ak.editorLevel';
export const EDITOR_LEVEL_ID = 'editor-playtest';
const CUSTOM_KEY = 'ak.customContent';
const RECORDS_KEY = 'ak.records';

const builtin = import.meta.glob('/data/{operators,enemies,levels}/*.json', { eager: true, import: 'default' });

export function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writeStorage(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function editorLevelEntry(): RawEntry | null {
  const data = readStorage<unknown>(EDITOR_LEVEL_KEY, null);
  return data ? { source: '编辑器试玩', kind: 'level', data: { ...(data as object), id: EDITOR_LEVEL_ID } } : null;
}

export function setEditorLevel(level: unknown): boolean {
  return writeStorage(EDITOR_LEVEL_KEY, level);
}

/** Validate one entry against everything else; returns its problems. */
function checkEntry(base: RawEntry[], entry: RawEntry): string[] {
  const { issues } = loadContent([...base.filter((e) => e.source !== entry.source), entry]);
  return issues.find((i) => i.source === entry.source)?.messages ?? [];
}

/** Shrink an image to at most `max` px and return a data URL (keeps browser storage small). */
async function toDataUrl(file: Blob, max = 256): Promise<string> {
  if (file.type === 'image/svg+xml') {
    return await new Promise((ok, fail) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result));
      r.onerror = () => fail(r.error);
      r.readAsDataURL(file);
    });
  }
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s);
  c.height = Math.round(bmp.height * s);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/webp', 0.9);
}

class LocalSource implements DataSource {
  readonly mode = 'local';
  private entries: RawEntry[] = [];

  private builtinEntries(): RawEntry[] {
    return Object.entries(builtin)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, data]) => ({ source: path, kind: kindFromPath(path), data }));
  }

  async load() {
    this.entries = [...this.builtinEntries(), ...readStorage<RawEntry[]>(CUSTOM_KEY, [])];
    const all = [...this.entries];
    const ed = editorLevelEntry();
    if (ed) all.push(ed);
    await ensureIcons(JSON.stringify(all.slice(Object.keys(builtin).length)));
    return { ...loadContent(all), entries: all };
  }

  async save(kind: ContentKind, data: { id: string }): Promise<SaveResult> {
    const entry: RawEntry = { source: `browser:${kind}:${data.id}`, kind, data };
    const errors = checkEntry(this.entries, entry);
    if (errors.length) return { ok: false, errors };
    // Store the canonical form, like the server does on disk.
    entry.data = canonicalize(kind, data);
    const custom = readStorage<RawEntry[]>(CUSTOM_KEY, []).filter((e) => e.source !== entry.source);
    custom.push(entry);
    if (!writeStorage(CUSTOM_KEY, custom)) return { ok: false, errors: ['浏览器存储已满或不可用'] };
    return { ok: true };
  }

  async remove(kind: ContentKind, id: string) {
    writeStorage(
      CUSTOM_KEY,
      readStorage<RawEntry[]>(CUSTOM_KEY, []).filter((e) => e.source !== `browser:${kind}:${id}`),
    );
  }

  uploadImage(file: Blob) {
    return toDataUrl(file);
  }

  async records() {
    return readStorage<Record<string, LevelRecord>>(RECORDS_KEY, {});
  }

  async addRecord(levelId: string, result: { won: boolean; stars: number; time: number }) {
    const all = readStorage<Record<string, LevelRecord>>(RECORDS_KEY, {});
    const r = (all[levelId] ??= { stars: 0, bestTime: null, clears: 0, attempts: 0 });
    r.attempts++;
    if (result.won) {
      r.clears++;
      r.stars = Math.max(r.stars, result.stars);
      r.bestTime = r.bestTime === null ? result.time : Math.min(r.bestTime, result.time);
    }
    writeStorage(RECORDS_KEY, all);
  }

  iconUrl(name: string, color: string) {
    return localIconUrl(name, color);
  }

  private stored(): { meta: SnapshotMeta; entries: RawEntry[]; client: Record<string, unknown> }[] {
    return readStorage(SNAPSHOTS_KEY, []);
  }

  private capture(id: string, name: string) {
    const entries = readStorage<RawEntry[]>(CUSTOM_KEY, []);
    const counts = { operator: 0, enemy: 0, level: 0 } as Record<ContentKind, number>;
    for (const e of entries) if (e.kind && e.kind !== 'pack') counts[e.kind]++;
    const snap = { meta: { id, name, createdAt: new Date().toISOString(), counts, assets: 0, bytes: 0 }, entries, client: clientState() };
    snap.meta.bytes = JSON.stringify(snap).length;
    return snap;
  }

  async snapshots(): Promise<SnapshotList> {
    const list = this.stored().map((s) => s.meta).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { snapshots: list, backup: readStorage<{ meta: SnapshotMeta } | null>(SNAPSHOT_BACKUP_KEY, null)?.meta ?? null, max: MAX_SNAPSHOTS };
  }

  async createSnapshot(name: string, replaceOldest: boolean): Promise<SnapshotMeta> {
    let all = this.stored().sort((a, b) => b.meta.createdAt.localeCompare(a.meta.createdAt));
    if (all.length >= MAX_SNAPSHOTS) {
      if (!replaceOldest) throw new SnapshotFullError(`最多保存 ${MAX_SNAPSHOTS} 个快照`);
      all = all.slice(0, MAX_SNAPSHOTS - 1);
    }
    const snap = this.capture(`s-${Date.now()}`, name.trim().slice(0, 60) || '未命名快照');
    if (!writeStorage(SNAPSHOTS_KEY, [snap, ...all])) throw new Error('浏览器存储空间不足');
    return snap.meta;
  }

  async restoreSnapshot(id: string): Promise<void> {
    const snap = this.stored().find((s) => s.meta.id === id);
    if (!snap) throw new Error('快照不存在');
    writeStorage(SNAPSHOT_BACKUP_KEY, this.capture('backup', `恢复「${snap.meta.name}」之前`));
    writeStorage(CUSTOM_KEY, snap.entries);
    applyClientState(snap.client);
  }

  async undoRestore(): Promise<void> {
    const snap = readStorage<{ entries: RawEntry[]; client: Record<string, unknown> } | null>(SNAPSHOT_BACKUP_KEY, null);
    if (!snap) throw new Error('没有可撤销的恢复');
    writeStorage(CUSTOM_KEY, snap.entries);
    applyClientState(snap.client);
    try {
      localStorage.removeItem(SNAPSHOT_BACKUP_KEY);
    } catch {
      // ignore
    }
  }

  async deleteSnapshot(id: string): Promise<void> {
    writeStorage(
      SNAPSHOTS_KEY,
      this.stored().filter((s) => s.meta.id !== id),
    );
  }

  async renameSnapshot(id: string, name: string): Promise<void> {
    const all = this.stored();
    const s = all.find((x) => x.meta.id === id);
    if (s) s.meta.name = name.trim().slice(0, 60) || s.meta.name;
    writeStorage(SNAPSHOTS_KEY, all);
  }

  searchIcons(q: string) {
    return searchLocalIcons(q);
  }
}

class ServerSource implements DataSource {
  readonly mode = 'server';

  async load() {
    const r = await fetch('/api/content');
    const { entries } = (await r.json()) as { entries: RawEntry[] };
    const all = [...entries];
    const ed = editorLevelEntry();
    if (ed) all.push(ed);
    return { ...loadContent(all), entries: all };
  }

  async save(kind: ContentKind, data: { id: string }): Promise<SaveResult> {
    const r = await fetch(`/api/content/${kind}/${encodeURIComponent(data.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (r.ok) return { ok: true };
    const j = (await r.json().catch(() => ({}))) as { error?: string; details?: string[] };
    return { ok: false, errors: j.details ?? [j.error ?? `HTTP ${r.status}`] };
  }

  async remove(kind: ContentKind, id: string) {
    await fetch(`/api/content/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async uploadImage(file: Blob) {
    const r = await fetch('/api/assets', { method: 'POST', body: file });
    const j = (await r.json()) as { url?: string; error?: string };
    if (!r.ok || !j.url) throw new Error(j.error ?? `HTTP ${r.status}`);
    return j.url;
  }

  async records() {
    return (await (await fetch('/api/records')).json()) as Record<string, LevelRecord>;
  }

  async addRecord(levelId: string, result: { won: boolean; stars: number; time: number }) {
    await fetch(`/api/records/${encodeURIComponent(levelId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(result),
    });
  }

  iconUrl(name: string, color: string) {
    return `/api/icons/game-icons/${name}.svg?color=${encodeURIComponent(color)}`;
  }

  async searchIcons(q: string) {
    const j = (await (await fetch(`/api/icons/search?q=${encodeURIComponent(q)}&limit=160`)).json()) as { names: string[] };
    return j.names;
  }

  private async call<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
    const r = await fetch(url, {
      method: init?.method ?? 'GET',
      headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
      body: init?.body ? JSON.stringify(init.body) : undefined,
    });
    const j = (await r.json().catch(() => ({}))) as T & { error?: string; full?: boolean };
    if (r.status === 409 && j.full) throw new SnapshotFullError(j.error ?? '快照已满');
    if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
    return j;
  }

  snapshots() {
    return this.call<SnapshotList>('/api/snapshots');
  }

  createSnapshot(name: string, replaceOldest: boolean) {
    return this.call<SnapshotMeta>('/api/snapshots', { method: 'POST', body: { name, replaceOldest, client: clientState() } });
  }

  async restoreSnapshot(id: string) {
    const r = await this.call<{ client: Record<string, unknown> }>(`/api/snapshots/${encodeURIComponent(id)}/restore`, { method: 'POST', body: { client: clientState() } });
    applyClientState(r.client);
  }

  async undoRestore() {
    const r = await this.call<{ client: Record<string, unknown> }>('/api/snapshots/undo', { method: 'POST', body: {} });
    applyClientState(r.client);
  }

  async deleteSnapshot(id: string) {
    await this.call(`/api/snapshots/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async renameSnapshot(id: string, name: string) {
    await this.call(`/api/snapshots/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name } });
  }
}

let current: DataSource | null = null;

/** Use the server when `/api/health` answers, otherwise browser-only mode. */
export async function getSource(): Promise<DataSource> {
  if (current) return current;
  // The app has no backend to look for.
  if (isApp) return (current = new LocalSource());
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1500);
    const r = await fetch('/api/health', { signal: ctl.signal });
    clearTimeout(t);
    current = r.ok && (await r.json()).ok ? new ServerSource() : new LocalSource();
  } catch {
    current = new LocalSource();
  }
  return current;
}

/** Synchronous access after `getSource()` resolved (icon URLs are needed during rendering). */
export function source(): DataSource {
  if (!current) throw new Error('data source not initialised');
  return current;
}
