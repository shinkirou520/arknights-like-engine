import { Grid } from '../../core/grid';
import type { LevelDef } from '../../data/schema';
import { EDITOR_LEVEL_ID } from '../../data/source';
import { Renderer } from '../../render/renderer';
import { h } from '../../ui/dom';
import { stageHash, type App, type Screen } from '../app';
import { diamonds, enemyChip, levelCode, levelEnemies, levelTitle } from '../components';
import { page } from './shell';

function nodeLayout(count: number): { x: number; y: number }[] {
  return Array.from({ length: count }, (_, i) => ({ x: 110 + i * 190, y: i % 2 ? 230 : 120 }));
}

/** Stage map for main-line levels (作战) or sandbox test levels (沙盒). */
export function homeScreen(app: App, selectedId: string | undefined, category: LevelDef['category'] = 'main'): Screen {
  const sandbox = category === 'sandbox';
  const levels = [...app.content.levels.values()].filter((l) => l.category === category);
  const builtin = (l: LevelDef) => (app.content.sources.get(`level:${l.id}`) ?? '').startsWith('/data/');
  levels.sort(
    (a, b) =>
      Number(a.id === EDITOR_LEVEL_ID) - Number(b.id === EDITOR_LEVEL_ID) ||
      Number(!builtin(a)) - Number(!builtin(b)) ||
      a.id.localeCompare(b.id, undefined, { numeric: true }),
  );
  const firstUncleared = levels.find((l) => !app.records[l.id]?.clears);
  let selected = levels.find((l) => l.id === selectedId) ?? (sandbox ? levels[0] : (firstUncleared ?? levels[0]));

  const detail = h('aside.detail');
  const map = h('div.stage-map');
  const pts = nodeLayout(levels.length);
  map.style.width = `${Math.max(600, (pts.at(-1)?.x ?? 0) + 110)}px`;
  map.style.height = '340px';

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.innerHTML = pts
    .slice(1)
    .map((p, i) => {
      const a = pts[i];
      return `<path d="M${a.x + 75} ${a.y} L${(a.x + p.x) / 2} ${a.y} L${(a.x + p.x) / 2} ${p.y} L${p.x - 75} ${p.y}" stroke="rgba(255,255,255,0.22)" stroke-width="2" fill="none" stroke-dasharray="6 5"/>`;
    })
    .join('');
  map.appendChild(svg);

  const nodes = levels.map((l, i) => {
    const boss = levelEnemies(l).some((e) => app.content.enemies.get(e.id)?.level === 'boss');
    const rec = app.records[l.id];
    const el = h(
      `div.stage-node${boss ? '.boss' : ''}${builtin(l) ? '' : '.custom'}`,
      { style: { left: `${pts[i].x}px`, top: `${pts[i].y}px` }, onclick: () => select(l) },
      h('div.code', levelCode(l)),
      h('div.nm', levelTitle(l)),
      sandbox ? null : diamonds(rec?.stars ?? 0),
    );
    map.appendChild(el);
    return el;
  });

  function select(l: LevelDef): void {
    selected = l;
    history.replaceState(null, '', stageHash(l));
    nodes.forEach((n, i) => n.classList.toggle('on', levels[i] === l));
    renderDetail();
  }

  function renderDetail(): void {
    const l = selected;
    if (!l) {
      detail.replaceChildren(
        h('div.scroll', h('p.muted', sandbox ? '没有沙盒关卡。在编辑器中把关卡的「类别」设为「沙盒」即可。' : '没有可用的关卡。去编辑器里创建一个吧。')),
      );
      return;
    }
    const rec = app.records[l.id];
    const preview = h<HTMLCanvasElement>('canvas.preview');
    const enemies = levelEnemies(l);
    detail.replaceChildren(
      h(
        'div.scroll',
        h('div.code', levelCode(l)),
        h('div.name', levelTitle(l)),
        h('p.desc', l.description || '—'),
        h('h5', '作战参数', h('span.latin', 'PARAMETERS')),
        h(
          'div.stat-row',
          (sandbox
            ? [
                ['初始费用', l.initialCost],
                ['费用/秒', l.costRegen],
                ['部署上限', l.deployLimit],
                ['编队人数', l.squadSize],
              ]
            : [
                ['生命值', l.lifePoints],
                ['初始费用', l.initialCost],
                ['部署上限', l.deployLimit],
                ['编队人数', l.squadSize],
              ]
          ).map(([k, v]) => h('div', h('div.k', String(k)), h('div.v', String(v)))),
        ),
        preview,
        h('h5', '敌方情报', h('span.latin', 'ENEMY INFO')),
        h('div.enemy-list', enemies.map((e) => (app.content.enemies.get(e.id) ? enemyChip(app.content.enemies.get(e.id)!, e.count) : null))),
      ),
      h(
        'div.actions',
        sandbox
          ? h('div.record', '测试关卡：不会结束，不扣生命，不记录成绩')
          : h('div.record', diamonds(rec?.stars ?? 0), rec?.bestTime ? `最佳 ${rec.bestTime.toFixed(1)}s · 通关 ${rec.clears} 次` : rec ? `尝试 ${rec.attempts} 次` : '未通关'),
        h(
          'button.btn.primary.big',
          { onclick: () => app.go(`#/squad/${encodeURIComponent(l.id)}`) },
          h('span.zh', sandbox ? '进入测试' : '开始行动'),
          h('span.en', sandbox ? 'TEST' : 'START'),
        ),
      ),
    );
    // Map preview after layout so the canvas has a size.
    requestAnimationFrame(() => {
      const r = new Renderer(preview);
      const grid = new Grid(l.tiles);
      r.layout(grid, [6, 6, 6, 6]);
      r.drawMap(grid, l.tiles, 0);
    });
  }

  const issues = app.issues.length
    ? h(
        'div.issues',
        h('h4', `${app.issues.length} 项内容未能加载`),
        app.issues.map((i) => h('div', h('b', i.source), h('pre', i.messages.join('\n')))),
      )
    : null;

  const el = page(
    app,
    sandbox ? 'sandbox' : 'operation',
    h(
      'div.home',
      h(
        'main.map-area',
        h(
          'div.chapter',
          h('span.big', sandbox ? 'SANDBOX' : 'OPERATION'),
          h('div.title-block', h('span.zh', sandbox ? '沙盒' : '作战'), h('span.en', sandbox ? 'test only · not in main line' : `${levels.length} stages`)),
        ),
        map,
        issues,
      ),
      detail,
    ),
  );
  if (selected) select(selected);
  else renderDetail();
  return { el };
}
