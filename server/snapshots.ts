import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KIND_DIR } from '../src/data/format';
import type { ContentKind } from '../src/data/registry';
import type { ContentStore } from './store';

export const MAX_SNAPSHOTS = 5;
const BACKUP_ID = 'before-restore';
const SNAPSHOT_ID = /^s-[0-9]{8}-[0-9]{6}-[0-9]{3}$/;

export interface SnapshotMeta {
  id: string;
  name: string;
  createdAt: string;
  counts: Record<ContentKind, number>;
  assets: number;
  bytes: number;
}

interface SnapshotFile {
  meta: SnapshotMeta;
  /** Content files exactly as they were on disk (canonical text). */
  files: { kind: ContentKind; name: string; text: string }[];
  /** Client-side configuration (squads…) handed back to the browser on restore. */
  client: Record<string, unknown>;
}

function writeAtomic(path: string, data: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

function newId(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `s-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

/**
 * Up to five named snapshots of every operator, enemy and level (plus the uploaded images they use),
 * stored under data/snapshots/<id>/. Restoring first saves the current state as a separate
 * "before restore" backup so the last restore can be undone.
 */
export class SnapshotStore {
  readonly dir: string;

  constructor(
    private readonly dataDir: string,
    private readonly content: ContentStore,
    private readonly assetDir: string,
  ) {
    this.dir = join(dataDir, 'snapshots');
    mkdirSync(this.dir, { recursive: true });
  }

  private read(id: string): SnapshotFile | null {
    const file = join(this.dir, id, 'snapshot.json');
    if (!existsSync(file)) return null;
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as SnapshotFile;
    } catch {
      return null;
    }
  }

  list(): { snapshots: SnapshotMeta[]; backup: SnapshotMeta | null; max: number } {
    const snapshots = readdirSync(this.dir)
      .filter((d) => SNAPSHOT_ID.test(d))
      .map((d) => this.read(d)?.meta)
      .filter((m): m is SnapshotMeta => !!m)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { snapshots, backup: this.read(BACKUP_ID)?.meta ?? null, max: MAX_SNAPSHOTS };
  }

  /** Capture the current data. Fails when full unless `replaceOldest`. */
  create(name: string, client: Record<string, unknown>, replaceOldest: boolean): SnapshotMeta | { error: string; full?: true } {
    const { snapshots } = this.list();
    if (snapshots.length >= MAX_SNAPSHOTS) {
      if (!replaceOldest) return { error: `最多保存 ${MAX_SNAPSHOTS} 个快照，请先删除一个`, full: true };
      this.remove(snapshots[snapshots.length - 1].id);
    }
    let id = newId();
    while (existsSync(join(this.dir, id))) id = `${id.slice(0, -3)}${String((Number(id.slice(-3)) + 1) % 1000).padStart(3, '0')}`;
    return this.capture(id, name.trim().slice(0, 60) || '未命名快照', client);
  }

  private capture(id: string, name: string, client: Record<string, unknown>): SnapshotMeta {
    const files: SnapshotFile['files'] = [];
    const counts = { operator: 0, enemy: 0, level: 0 } as Record<ContentKind, number>;
    for (const [kind, sub] of Object.entries(KIND_DIR) as [ContentKind, string][]) {
      const folder = join(this.dataDir, sub);
      if (!existsSync(folder)) continue;
      for (const f of readdirSync(folder).sort()) {
        if (!f.endsWith('.json')) continue;
        files.push({ kind, name: f, text: readFileSync(join(folder, f), 'utf8') });
        counts[kind]++;
      }
    }
    // Keep the uploaded images the content refers to, so deleting an upload can't break a restore.
    const referenced = new Set<string>();
    for (const f of files) for (const m of f.text.matchAll(/\/assets\/([a-f0-9]{16}\.(?:png|jpg|gif|webp|svg))/g)) referenced.add(m[1]);
    const target = join(this.dir, id);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(join(target, 'assets'), { recursive: true });
    let assets = 0;
    for (const a of referenced) {
      const src = join(this.assetDir, a);
      if (existsSync(src)) {
        copyFileSync(src, join(target, 'assets', a));
        assets++;
      }
    }
    const meta: SnapshotMeta = { id, name, createdAt: new Date().toISOString(), counts, assets, bytes: 0 };
    const body: SnapshotFile = { meta, files, client };
    meta.bytes = Buffer.byteLength(JSON.stringify(body));
    writeAtomic(join(target, 'snapshot.json'), JSON.stringify(body));
    return meta;
  }

  private apply(snap: SnapshotFile, id: string): void {
    const keep = new Map<string, Set<string>>();
    for (const [kind, sub] of Object.entries(KIND_DIR) as [ContentKind, string][]) {
      mkdirSync(join(this.dataDir, sub), { recursive: true });
      keep.set(kind, new Set());
    }
    for (const f of snap.files) {
      // Only plain content file names; anything else in a tampered snapshot is ignored.
      if (!KIND_DIR[f.kind] || !/^[a-z0-9][a-z0-9-]{0,63}\.json$/.test(f.name)) continue;
      writeAtomic(join(this.dataDir, KIND_DIR[f.kind], f.name), f.text);
      keep.get(f.kind)!.add(f.name);
    }
    for (const [kind, sub] of Object.entries(KIND_DIR) as [ContentKind, string][]) {
      for (const f of readdirSync(join(this.dataDir, sub))) {
        if (f.endsWith('.json') && !keep.get(kind)!.has(f)) unlinkSync(join(this.dataDir, sub, f));
      }
    }
    const assets = join(this.dir, id, 'assets');
    if (existsSync(assets)) {
      mkdirSync(this.assetDir, { recursive: true });
      for (const a of readdirSync(assets)) if (!existsSync(join(this.assetDir, a))) copyFileSync(join(assets, a), join(this.assetDir, a));
    }
    this.content.reload();
  }

  /** Replace all content with a snapshot; the current state becomes the undo backup. */
  restore(id: string, client: Record<string, unknown>): { client: Record<string, unknown> } | { error: string } {
    if (!SNAPSHOT_ID.test(id)) return { error: '无效的快照 ID' };
    const snap = this.read(id);
    if (!snap) return { error: '快照不存在' };
    this.capture(BACKUP_ID, `恢复「${snap.meta.name}」之前`, client);
    this.apply(snap, id);
    return { client: snap.client ?? {} };
  }

  /** Put back the state saved right before the last restore. */
  undo(): { client: Record<string, unknown> } | { error: string } {
    const snap = this.read(BACKUP_ID);
    if (!snap) return { error: '没有可撤销的恢复' };
    this.apply(snap, BACKUP_ID);
    rmSync(join(this.dir, BACKUP_ID), { recursive: true, force: true });
    return { client: snap.client ?? {} };
  }

  remove(id: string): boolean {
    if (!SNAPSHOT_ID.test(id) || !existsSync(join(this.dir, id))) return false;
    rmSync(join(this.dir, id), { recursive: true, force: true });
    return true;
  }

  rename(id: string, name: string): SnapshotMeta | null {
    const snap = SNAPSHOT_ID.test(id) ? this.read(id) : null;
    if (!snap) return null;
    snap.meta.name = name.trim().slice(0, 60) || snap.meta.name;
    writeAtomic(join(this.dir, id, 'snapshot.json'), JSON.stringify(snap));
    return snap.meta;
  }
}
