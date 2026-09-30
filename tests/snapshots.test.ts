import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MAX_SNAPSHOTS, SnapshotStore } from '../server/snapshots';
import { AssetStore, ContentStore } from '../server/store';

const dir = mkdtempSync(join(tmpdir(), 'ak-snap-'));
for (const sub of ['operators', 'enemies', 'levels']) cpSync(join('data', sub), join(dir, sub), { recursive: true });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const content = new ContentStore(dir);
const assets = new AssetStore(join(dir, 'assets'));
const store = new SnapshotStore(dir, content, join(dir, 'assets'));
const soldier = () => JSON.parse(readFileSync(join(dir, 'enemies', 'soldier.json'), 'utf8'));

describe('snapshot store', () => {
  it(`keeps at most ${MAX_SNAPSHOTS} snapshots and can replace the oldest`, () => {
    const made = [];
    for (let i = 0; i < MAX_SNAPSHOTS; i++) {
      const m = store.create(`s${i}`, {}, false);
      if ('error' in m) throw new Error(m.error);
      made.push(m);
    }
    const full = store.create('extra', {}, false);
    expect(full).toMatchObject({ full: true });
    const replaced = store.create('extra', {}, true);
    expect('id' in replaced).toBe(true);
    const names = store.list().snapshots.map((s) => s.name);
    expect(names).toHaveLength(MAX_SNAPSHOTS);
    expect(names).not.toContain('s0');
    expect(names[0]).toBe('extra');
    for (const s of store.list().snapshots) store.remove(s.id);
    expect(store.list().snapshots).toEqual([]);
  });

  it('restores all content and client config, and the restore can be undone', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);
    const up = assets.save(png) as { name: string };
    expect(content.put('enemy', 'soldier', { ...soldier(), icon: `/assets/${up.name}` }).ok).toBe(true);
    const snap = store.create('before', { 'ak.squad.1-1': [{ id: 'guard', skill: 1 }] }, false);
    if ('error' in snap) throw new Error(snap.error);
    expect(snap.counts.enemy).toBeGreaterThan(5);
    expect(snap.assets).toBe(1);

    // Change things after the snapshot: edit, add, delete, drop the uploaded image.
    expect(content.put('enemy', 'soldier', { ...soldier(), hp: 1 }).ok).toBe(true);
    expect(content.put('enemy', 'newbie', { id: 'newbie', name: '新', hp: 1, atk: 1, speed: 1 }).ok).toBe(true);
    expect(content.remove('level', '1-1')).toBe(true);
    unlinkSync(join(dir, 'assets', up.name));

    const r = store.restore(snap.id, { 'ak.squad.1-1': [] });
    expect(r).toEqual({ client: { 'ak.squad.1-1': [{ id: 'guard', skill: 1 }] } });
    expect(soldier().hp).toBe(1650);
    expect(existsSync(join(dir, 'enemies', 'newbie.json'))).toBe(false);
    expect(existsSync(join(dir, 'levels', '1-1.json'))).toBe(true);
    expect(existsSync(join(dir, 'assets', up.name))).toBe(true);
    expect(JSON.parse(content.json()).entries.some((e: { data: { id: string } }) => e.data.id === 'newbie')).toBe(false);

    // The pre-restore state is kept outside the five slots and can be put back.
    const { backup, snapshots } = store.list();
    expect(backup?.name).toContain('before');
    expect(snapshots).toHaveLength(1);
    const u = store.undo();
    expect(u).toEqual({ client: { 'ak.squad.1-1': [] } });
    expect(soldier().hp).toBe(1);
    expect(existsSync(join(dir, 'enemies', 'newbie.json'))).toBe(true);
    expect(existsSync(join(dir, 'levels', '1-1.json'))).toBe(false);
    expect(store.list().backup).toBeNull();
  });

  it('rejects bad ids and ignores file names outside the content folders', () => {
    expect(store.restore('../../etc', {})).toEqual({ error: '无效的快照 ID' });
    expect(store.remove('../x')).toBe(false);
    const snap = store.create('tamper', {}, false);
    if ('error' in snap) throw new Error(snap.error);
    const file = join(store.dir, snap.id, 'snapshot.json');
    const body = JSON.parse(readFileSync(file, 'utf8'));
    body.files.push({ kind: 'enemy', name: '../../escape.json', text: '{}' });
    writeFileSync(file, JSON.stringify(body));
    store.restore(snap.id, {});
    expect(existsSync(join(dir, '..', 'escape.json'))).toBe(false);
    expect(readdirSync(join(dir, 'enemies')).every((f) => f.endsWith('.json'))).toBe(true);
  });
});
