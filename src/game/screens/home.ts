import { Grid } from '../../core/grid';
import { buildRoutePath, type Waypoint } from '../../core/pathfinding';
import type { LevelDef } from '../../data/schema';
import { EDITOR_LEVEL_ID } from '../../data/source';
import { Renderer } from '../../render/renderer';
import { h } from '../../ui/dom';
import { stageHash, type App, type Screen } from '../app';
import { diamonds, enemyChip, levelCode, levelEnemies, levelTitle } from '../components';
import { page } from './shell';

/** Backdrop frames per second: slow drifting light needs no more, and phones stay cool. */
const HERO_FPS = 30;

/**
 * Stage select for main-line levels (作战) or sandbox test levels (沙盒): the selected battlefield
 * fills the screen with enemy routes flowing across it, stages run along the bottom, and the
 * briefing sits on the right.
 */
export function homeScreen(app: App, selectedId: string | undefined, category: LevelDef['category'] = 'main'): Screen {
  const sandbox = category === 'sandbox';
  const builtin = (l: LevelDef) => (app.content.sources.get(`level:${l.id}`) ?? '').startsWith('/data/');
  const levels = [...app.content.levels.values()]
    .filter((l) => l.category === category)
    .sort(
      (a, b) =>
        Number(a.id === EDITOR_LEVEL_ID) - Number(b.id === EDITOR_LEVEL_ID) ||
        Number(!builtin(a)) - Number(!builtin(b)) ||
        a.id.localeCompare(b.id, undefined, { numeric: true }),
    );
  const firstUncleared = levels.find((l) => !app.records[l.id]?.clears);
  let selected = levels.find((l) => l.id === selectedId) ?? (sandbox ? levels[0] : (firstUncleared ?? levels[0]));

  const detail = h('aside.brief');
  const canvas = h<HTMLCanvasElement>('canvas.hero-map');
  const title = h('header.hero-title');
  const strip = h('div.stage-strip');
  const renderer = new Renderer(canvas);
  renderer.maxDpr = 1.5;

  const nodes = levels.map((l) => {
    const boss = levelEnemies(l).some((e) => app.content.enemies.get(e.id)?.level === 'boss');
    const rec = app.records[l.id];
    return h(
      `button.stage-node${boss ? '.boss' : ''}${builtin(l) ? '' : '.custom'}${rec?.clears ? '.cleared' : ''}`,
      { onclick: () => select(l) },
      h('span.code', levelCode(l)),
      h('span.nm', levelTitle(l)),
      sandbox ? null : diamonds(rec?.stars ?? 0),
    );
  });
  strip.append(...nodes);

  // --- backdrop --------------------------------------------------------------
  let scene: { grid: Grid; rows: string[]; paths: { path: Waypoint[]; fly: boolean }[] } | null = null;
  let size = { w: 0, h: 0 };
  let raf = 0;
  let lastPaint = 0;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function setScene(l: LevelDef): void {
    const grid = new Grid(l.tiles);
    const paths = l.routes.flatMap((r) => {
      const res = buildRoutePath(grid, r.checkpoints, r.motion);
      return 'path' in res ? [{ path: res.path, fly: r.motion === 'fly' }] : [];
    });
    scene = { grid, rows: l.tiles, paths };
    layout();
  }

  function layout(): void {
    if (!scene || !size.w) return;
    // Keep the battlefield clear of the title above and the stage strip below.
    const top = title.offsetTop + title.offsetHeight + 6;
    const bottom = size.h - strip.offsetTop + 14;
    renderer.layoutTo(scene.grid, size.w, size.h, [Math.min(top, size.h * 0.4), 20, Math.min(bottom, size.h * 0.4), 20]);
    paint(performance.now());
  }

  function paint(now: number): void {
    if (!scene || !size.w) return;
    lastPaint = now;
    renderer.drawMap(scene.grid, scene.rows, now / 1000);
    for (const p of scene.paths) renderer.drawFlow(p.path, p.fly ? '#9ad1ff' : '#ff6b72', now / 1000);
  }

  const loop = (now: number) => {
    if (now - lastPaint >= 1000 / HERO_FPS - 2) paint(now);
    raf = requestAnimationFrame(loop);
  };
  const ro = new ResizeObserver(() => {
    size = { w: canvas.clientWidth, h: canvas.clientHeight };
    layout();
  });
  ro.observe(canvas);

  // --- selection ---------------------------------------------------------------
  function select(l: LevelDef): void {
    selected = l;
    history.replaceState(null, '', stageHash(l));
    nodes.forEach((n, i) => {
      const on = levels[i] === l;
      n.classList.toggle('on', on);
      if (on) n.scrollIntoView({ block: 'nearest', inline: 'center' });
    });
    title.replaceChildren(h('span.code', levelCode(l)), h('h1', levelTitle(l)));
    setScene(l);
    renderDetail(l);
  }

  function renderDetail(l: LevelDef): void {
    const rec = app.records[l.id];
    const enemies = levelEnemies(l);
    const params: [string, number][] = [
      sandbox ? ['费用/秒', l.costRegen] : ['生命值', l.lifePoints],
      ['初始费用', l.initialCost],
      ['部署上限', l.deployLimit],
      ['编队人数', l.squadSize],
    ];
    detail.replaceChildren(
      h(
        'div.scroll',
        l.description ? h('p.desc', l.description) : null,
        h('div.stat-row', params.map(([k, v]) => h('div', h('div.k', k), h('div.v', String(v))))),
        enemies.length
          ? [
              h('h5', '敌方情报', h('span.num', `${enemies.reduce((n, e) => n + e.count, 0)}`)),
              h('div.enemy-list', enemies.map((e) => (app.content.enemies.get(e.id) ? enemyChip(app.content.enemies.get(e.id)!, e.count) : null))),
            ]
          : null,
      ),
      h(
        'div.actions',
        sandbox
          ? h('div.record', '不会结束，不记录成绩')
          : h('div.record', diamonds(rec?.stars ?? 0), rec?.bestTime ? `最佳 ${rec.bestTime.toFixed(1)}s` : rec ? `尝试 ${rec.attempts} 次` : '未通关'),
        h(
          'button.btn.primary.big',
          { onclick: () => app.go(`#/squad/${encodeURIComponent(l.id)}`) },
          h('span.zh', sandbox ? '进入测试' : '开始行动'),
          h('span.en', sandbox ? 'Test' : 'Start'),
        ),
      ),
    );
  }

  const issues = app.issues.length
    ? h(
        'details.issues',
        h('summary', `${app.issues.length} 项内容未能加载`),
        app.issues.map((i) => h('div', h('b', i.source), h('pre', i.messages.join('\n')))),
      )
    : null;

  const el = page(app, sandbox ? 'sandbox' : 'operation', h('div.home', h('section.hero', canvas, title, issues, strip), detail));
  if (selected) {
    const first = selected;
    // After mounting, so the title and strip have a size to lay the map out around.
    queueMicrotask(() => select(first));
    if (!still) raf = requestAnimationFrame(loop);
  } else {
    detail.replaceChildren(
      h('div.scroll', h('p.muted', sandbox ? '没有沙盒关卡。在编辑器中把关卡的「类别」设为「沙盒」即可。' : '没有可用的关卡。去编辑器里创建一个吧。')),
    );
  }
  return {
    el,
    destroy() {
      cancelAnimationFrame(raf);
      ro.disconnect();
    },
  };
}
