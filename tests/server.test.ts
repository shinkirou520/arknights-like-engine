import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AssetStore, ContentStore, RecordStore, sniffImage, validId } from '../server/store';

const dir = mkdtempSync(join(tmpdir(), 'ak-store-'));
cpSync('data', dir, { recursive: true, filter: (src) => !src.includes('assets') && !src.endsWith('records.json') });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('content store', () => {
  const store = new ContentStore(dir);

  it('serves every built-in entry', () => {
    const { entries } = JSON.parse(store.json());
    expect(entries.length).toBeGreaterThan(20);
    expect(entries[0].source).toMatch(/^\/data\//);
  });

  it('validates before writing and rejects mismatched ids', () => {
    const bad = store.put('enemy', 'x1', { id: 'x1', name: 'x', hp: -1, atk: 0, speed: 1 });
    expect(bad.ok).toBe(false);
    expect(existsSync(join(dir, 'enemies', 'x1.json'))).toBe(false);
    expect(store.put('enemy', 'x1', { id: 'other', name: 'x', hp: 1, atk: 0, speed: 1 }).ok).toBe(false);
    expect(store.put('enemy', '../evil', { id: '../evil', name: 'x', hp: 1, atk: 0, speed: 1 }).ok).toBe(false);
  });

  it('writes, overwrites in place and deletes', () => {
    const v0 = store.version;
    expect(store.put('enemy', 'x2', { id: 'x2', name: 'first', hp: 1, atk: 0, speed: 1 }).ok).toBe(true);
    expect(store.version).toBeGreaterThan(v0);
    // Overwriting an existing id keeps its original file even if the file name differs.
    expect(store.put('enemy', 'soldier', { ...JSON.parse(readFileSync(join(dir, 'enemies', 'soldier.json'), 'utf8')), name: '改名' }).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'enemies', 'soldier.json'), 'utf8')).name).toBe('改名');
    expect(store.remove('enemy', 'x2')).toBe(true);
    expect(existsSync(join(dir, 'enemies', 'x2.json'))).toBe(false);
  });

  it('refuses levels that reference unknown content', () => {
    const r = store.put('level', 'lv', {
      id: 'lv', name: 'lv', tiles: ['S..G'],
      routes: [{ id: 'r', checkpoints: [{ x: 0, y: 0 }, { x: 3, y: 0 }] }],
      waves: [{ time: 0, enemy: 'ghost', route: 'r' }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join()).toMatch(/ghost/);
  });
});

describe('assets and records', () => {
  it('sniffs image types from bytes', () => {
    expect(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('png');
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe('svg');
    expect(sniffImage(Buffer.from('<html><script>alert(1)</script>'))).toBeNull();
  });

  it('stores uploads by content hash', () => {
    const assets = new AssetStore(join(dir, 'assets'));
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const a = assets.save(png);
    const b = assets.save(png);
    expect(a).toEqual(b);
    expect('name' in a && assets.path(a.name)).toBeTruthy();
    expect(assets.path('../../etc/passwd')).toBeNull();
    expect(assets.save(Buffer.from('nope'))).toHaveProperty('error');
  });

  it('keeps the best result per level', () => {
    const rec = new RecordStore(join(dir, 'records.json'));
    rec.add('1-1', { won: true, stars: 2, time: 90 });
    rec.add('1-1', { won: false, stars: 0, time: 10 });
    const r = rec.add('1-1', { won: true, stars: 3, time: 120 });
    expect(r).toEqual({ stars: 3, bestTime: 90, clears: 2, attempts: 3 });
    expect(new RecordStore(join(dir, 'records.json')).all()['1-1'].stars).toBe(3);
  });

  it('validates ids', () => {
    expect(validId('1-4')).toBe(true);
    expect(validId('a/b')).toBe(false);
    expect(validId('')).toBe(false);
  });
});
