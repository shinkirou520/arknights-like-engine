import type { SquadMember } from '../../core/battle';
import type { LevelDef, OperatorClass, OperatorDef } from '../../data/schema';
import { h, toast } from '../../ui/dom';
import { CLASS_ICON, CLASS_NAME, imgEl } from '../../ui/icons';
import { availableOperators, loadSquad, saveSquad, stageHash, type App, type Screen } from '../app';
import { CLASS_ORDER, levelCode, levelTitle, opCard, opDetail } from '../components';
import { appBar } from './shell';

/** Card grid with class filter chips + detail panel. Shared by the squad screen and the archive. */
export function operatorBrowser(
  ops: OperatorDef[],
  opts: {
    isSelected?: (d: OperatorDef) => number;
    onToggle?: (d: OperatorDef) => void;
    skillOf?: (d: OperatorDef) => number;
    onSkill?: (d: OperatorDef, i: number) => void;
  },
): { left: HTMLElement; right: HTMLElement; refresh(): void } {
  let filter: OperatorClass | 'all' = 'all';
  let focus: OperatorDef | undefined = ops[0];
  const grid = h('div.grid-cards');
  const right = h('aside.opdetail');
  const chips = h('div.filters');

  const renderChips = () => {
    const classes = CLASS_ORDER.filter((c) => ops.some((o) => o.class === c));
    chips.replaceChildren(
      h(`span.chip${filter === 'all' ? '.on' : ''}`, { onclick: () => ((filter = 'all'), refresh()) }, '全部'),
      ...classes.map((c) =>
        h(`span.chip${filter === c ? '.on' : ''}`, { onclick: () => ((filter = c), refresh()) }, imgEl(CLASS_ICON[c]), CLASS_NAME[c]),
      ),
    );
  };

  function refresh(): void {
    renderChips();
    grid.replaceChildren(
      ...ops
        .filter((o) => filter === 'all' || o.class === filter)
        .map((d) => {
          const order = opts.isSelected?.(d) ?? 0;
          return opCard(d, {
            selected: order > 0,
            order,
            focus: d === focus,
            onClick: () => {
              focus = d;
              opts.onToggle?.(d);
              refresh();
            },
          });
        }),
    );
    right.replaceChildren(
      focus
        ? opDetail(focus, opts.skillOf?.(focus) ?? 0, opts.onSkill ? (i) => (opts.onSkill!(focus!, i), refresh()) : undefined)
        : h('p.muted', { style: 'padding:20px' }, '没有干员'),
    );
  }
  refresh();
  return { left: h('div.left', chips, grid), right, refresh };
}

export function squadScreen(app: App, level: LevelDef): Screen {
  const ops = availableOperators(app, level);
  let squad: SquadMember[] = loadSquad(app, level);
  const count = h('div.count');
  const start = h<HTMLButtonElement>('button.btn.primary.big', { onclick: () => begin() }, h('span.zh', '开始作战'), h('span.en', 'MISSION START'));

  const update = () => {
    count.replaceChildren(String(squad.length), h('small', ` / ${level.squadSize}`));
    start.disabled = squad.length === 0;
    saveSquad(level, squad);
  };

  const browser = operatorBrowser(ops, {
    isSelected: (d) => squad.findIndex((m) => m.id === d.id) + 1,
    onToggle: (d) => {
      const i = squad.findIndex((m) => m.id === d.id);
      if (i >= 0) squad.splice(i, 1);
      else if (squad.length >= level.squadSize) toast(`编队已满（最多 ${level.squadSize} 人）`, 'error');
      else squad.push({ id: d.id, skill: 0 });
      update();
    },
    skillOf: (d) => squad.find((m) => m.id === d.id)?.skill ?? 0,
    onSkill: (d, i) => {
      const m = squad.find((x) => x.id === d.id);
      if (m) m.skill = i;
      else if (squad.length < level.squadSize) squad.push({ id: d.id, skill: i });
      update();
    },
  });

  function begin(): void {
    if (!squad.length) return;
    saveSquad(level, squad);
    app.go(`#/battle/${encodeURIComponent(level.id)}`);
  }

  update();
  const el = h(
    'div.screen',
    appBar(app, [
      h('button.btn.sm', { onclick: () => app.go(stageHash(level)) }, '‹ 返回'),
      h('div.title-block.sm', h('span.zh', `编队 · ${levelCode(level)} ${levelTitle(level)}`), h('span.en', 'Squad')),
    ]),
    h('div.squad', browser.left, browser.right),
    h(
      'div.squad-bar',
      h('div.title-block.sm', h('span.zh', '已选干员'), h('span.en', 'SELECTED')),
      count,
      h('div', { style: 'flex:1' }),
      h('button.btn', { onclick: () => ((squad = []), update(), browser.refresh()) }, '清空'),
      h(
        'button.btn',
        {
          onclick: () => {
            squad = ops.slice(0, level.squadSize).map((d) => ({ id: d.id, skill: squad.find((m) => m.id === d.id)?.skill ?? 0 }));
            update();
            browser.refresh();
          },
        },
        '快速编队',
      ),
      start,
    ),
  );
  return { el };
}
