import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, watch, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contentFileName, formatContent, KIND_DIR } from '../src/data/format';
import { loadContent, type ContentKind, type RawEntry } from '../src/data/registry';
import { ID_PATTERN } from '../src/data/schema';

export { KIND_DIR };
const ID_RE = ID_PATTERN;

export function validId(id: string): boolean {
  return ID_RE.test(id);
}

/** Write via a temp file + rename so a crash never leaves a half-written JSON file. */
function writeAtomic(path: string, data: string | Buffer): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

interface StoredEntry extends RawEntry {
  kind: ContentKind;
  id: string;
  file: string;
}

/**
 * Content JSON under `data/{operators,enemies,levels}`, cached in memory.
 * Sources are reported as `/data/<dir>/<file>` — the same names the static build uses.
 */
export class ContentStore {
  private entries: StoredEntry[] = [];
  version = 0;
  private body: string | null = null;

  constructor(readonly root: string) {
    for (const dir of Object.values(KIND_DIR)) mkdirSync(join(root, dir), { recursive: true });
    this.reload();
  }

  reload(): void {
    const out: StoredEntry[] = [];
    for (const [kind, dir] of Object.entries(KIND_DIR) as [ContentKind, string][]) {
      for (const file of readdirSync(join(this.root, dir)).sort()) {
        if (!file.endsWith('.json')) continue;
        const path = join(this.root, dir, file);
        let data: unknown;
        try {
          data = JSON.parse(readFileSync(path, 'utf8'));
        } catch (err) {
          data = { __parseError: (err as Error).message };
        }
        const id = (data as { id?: unknown })?.id;
        out.push({ source: `/data/${dir}/${file}`, kind, data, id: typeof id === 'string' ? id : file.slice(0, -5), file: path });
      }
    }
    this.entries = out;
    this.version++;
    this.body = null;
  }

  /** Cached JSON response body for GET /api/content. */
  json(): string {
    this.body ??= JSON.stringify({
      version: this.version,
      entries: this.entries.map(({ source, kind, data }) => ({ source, kind, data })),
    });
    return this.body;
  }

  /**
   * Validate `data` together with everything else, then write it. Returns problems instead of writing
   * if the new entry would not load (schema errors, unknown effect types, broken level references…).
   */
  put(kind: ContentKind, id: string, data: unknown): { ok: true; source: string } | { ok: false; errors: string[] } {
    if (!validId(id)) return { ok: false, errors: ['id 只能使用小写字母、数字和连字符，并以字母或数字开头（最多 64 个字符）'] };
    if ((data as { id?: unknown })?.id !== id) return { ok: false, errors: [`内容中的 id 必须是 "${id}"`] };
    const existing = this.entries.find((e) => e.kind === kind && e.id === id);
    // Canonical layout: data/<kind-dir>/<id>.json, written by the shared formatter.
    const file = join(this.root, KIND_DIR[kind], contentFileName(id));
    const source = `/data/${KIND_DIR[kind]}/${contentFileName(id)}`;
    const others = this.entries.filter((e) => e !== existing);
    const { issues } = loadContent([...others, { source, kind, data }]);
    const mine = issues.find((i) => i.source === source);
    if (mine) return { ok: false, errors: mine.messages };
    writeAtomic(file, formatContent(kind, data));
    if (existing && existing.file !== file) unlinkSync(existing.file);
    this.reload();
    return { ok: true, source };
  }

  remove(kind: ContentKind, id: string): boolean {
    const existing = this.entries.find((e) => e.kind === kind && e.id === id);
    if (!existing) return false;
    unlinkSync(existing.file);
    this.reload();
    return true;
  }

  /** Pick up hand edits to data/ without a restart. */
  watch(): void {
    let timer: NodeJS.Timeout | undefined;
    for (const dir of Object.values(KIND_DIR)) {
      try {
        watch(join(this.root, dir), () => {
          clearTimeout(timer);
          timer = setTimeout(() => this.reload(), 150);
        });
      } catch {
        // Watching is a convenience; some filesystems do not support it.
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Uploaded images
// ---------------------------------------------------------------------------

export const MAX_ASSET_BYTES = 8 * 1024 * 1024;
const ASSET_RE = /^[a-f0-9]{16}\.(png|jpg|gif|webp|svg)$/;

export function validAssetName(name: string): boolean {
  return ASSET_RE.test(name);
}

/** Identify an image by its bytes, never by the client's claimed type. */
export function sniffImage(buf: Buffer): 'png' | 'jpg' | 'gif' | 'webp' | 'svg' | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  const head = buf.subarray(0, 512).toString('utf8').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)) return 'svg';
  return null;
}

export class AssetStore {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  save(buf: Buffer): { name: string } | { error: string } {
    if (buf.length === 0) return { error: '文件为空' };
    if (buf.length > MAX_ASSET_BYTES) return { error: '文件超过 8MB' };
    const ext = sniffImage(buf);
    if (!ext) return { error: '只支持 PNG / JPEG / GIF / WebP / SVG 图片' };
    const name = `${createHash('sha256').update(buf).digest('hex').slice(0, 16)}.${ext}`;
    const path = join(this.dir, name);
    if (!existsSync(path)) writeAtomic(path, buf);
    return { name };
  }

  list(): { name: string; url: string; size: number }[] {
    return readdirSync(this.dir)
      .filter(validAssetName)
      .map((name) => ({ name, url: `/assets/${name}`, size: statSync(join(this.dir, name)).size }));
  }

  path(name: string): string | null {
    if (!validAssetName(name)) return null;
    const p = join(this.dir, name);
    return existsSync(p) ? p : null;
  }

  remove(name: string): boolean {
    const p = this.path(name);
    if (!p) return false;
    unlinkSync(p);
    return true;
  }
}

// ---------------------------------------------------------------------------
// Clear records
// ---------------------------------------------------------------------------

export interface LevelRecord {
  stars: number;
  bestTime: number | null;
  clears: number;
  attempts: number;
}

export class RecordStore {
  private data: Record<string, LevelRecord> = {};

  constructor(readonly file: string) {
    try {
      this.data = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      this.data = {};
    }
  }

  all(): Record<string, LevelRecord> {
    return this.data;
  }

  add(levelId: string, result: { won: boolean; stars: number; time: number }): LevelRecord {
    const r = (this.data[levelId] ??= { stars: 0, bestTime: null, clears: 0, attempts: 0 });
    r.attempts++;
    if (result.won) {
      r.clears++;
      r.stars = Math.max(r.stars, Math.max(0, Math.min(3, Math.round(result.stars))));
      r.bestTime = r.bestTime === null ? result.time : Math.min(r.bestTime, result.time);
    }
    writeAtomic(this.file, JSON.stringify(this.data, null, 2));
    return r;
  }
}
