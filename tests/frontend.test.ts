import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import icons from 'virtual:game-icons';
import { Grid } from '../src/core/grid';
import { localIconUrl } from '../src/data/local-icons';
import { DEPTH, playBounds, View } from '../src/render/view';
import { content } from './helpers';

describe('offline icons', () => {
  it('bundles every game-icon used by the built-in content and the UI', () => {
    const files = ['operators', 'enemies'].flatMap((d) => readdirSync(`data/${d}`).map((f) => `data/${d}/${f}`));
    const names = [...files, 'src/ui/icons.ts', 'src/game/screens/shell.ts'].flatMap((f) =>
      [...readFileSync(f, 'utf8').matchAll(/["']gi:([a-z0-9-]+)["']/g)].map((m) => m[1]),
    );
    expect(names.length).toBeGreaterThan(30);
    expect(names.filter((n) => !icons[n])).toEqual([]);
  });

  it('tints icons and survives unknown names', () => {
    expect(decodeURIComponent(localIconUrl('broadsword', '#ffd23f'))).toContain('#ffd23f');
    expect(localIconUrl('broadsword', '#ffd23f')).not.toContain('currentColor');
    expect(localIconUrl('no-such-icon', '#fff')).toMatch(/^data:image\/svg/);
    // Colours come from content files: anything that is not a plain colour is ignored.
    expect(decodeURIComponent(localIconUrl('shield', '"><script>'))).not.toContain('script');
  });
});

describe('map view', () => {
  it('ignores the outer walls but keeps gates in the border', () => {
    expect(playBounds(new Grid(['#####', '#...#', 'S...G', '#####']))).toEqual({ x0: 0, y0: 1, x1: 5, y1: 3 });
    expect(playBounds(new Grid(['##', '##']))).toEqual({ x0: 0, y0: 0, x1: 2, y1: 2 });
  });

  it.each([...content.levels.values()])('fits all playable tiles of $id between the HUD bars', (level) => {
    vi.stubGlobal('window', { devicePixelRatio: 2 });
    const grid = new Grid(level.tiles);
    const b = playBounds(grid);
    const v = new View();
    const pad: [number, number, number, number] = [48, 24, 104, 24];
    v.layoutSize({ width: 0, height: 0 } as HTMLCanvasElement, 844, 390, b, pad);
    expect(v.css(v.sx(b.x0))).toBeGreaterThanOrEqual(pad[3] - 1);
    expect(v.css(v.sx(b.x1))).toBeLessThanOrEqual(844 - pad[1] + 1);
    expect(v.css(v.sy(b.y0))).toBeGreaterThanOrEqual(pad[0] - 1);
    expect(v.css(v.sy(b.y1))).toBeLessThanOrEqual(390 - pad[2] + 1);
    // Big enough to hit with a finger.
    expect(v.css(v.tile)).toBeGreaterThanOrEqual(30);
    // Screen → tile → screen agrees with the projection.
    const y = b.y0;
    for (let x = b.x0; x < b.x1; x++) {
      const z = grid.tile(x, y) === '^' ? 0.24 : grid.tile(x, y) === '#' ? 0.4 : 0;
      expect(v.cellAt(v.css(v.sx(x + 0.5)), v.css(v.sy(y + 0.1, z)), grid)).toEqual({ x, y });
    }
    expect(DEPTH).toBeLessThan(1);
    vi.unstubAllGlobals();
  });
});
