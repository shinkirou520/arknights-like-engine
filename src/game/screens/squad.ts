import type { SquadMember } from '../../core/battle';
import type { LevelDef, OperatorClass, OperatorDef } from '../../data/schema';
import { haptic } from '../../platform';
import { h, toast } from '../../ui/dom';
import { CLASS_ICON, CLASS_NAME, imgEl, opIcon } from '../../ui/icons';
import { availableOperators, loadSquad, saveSquad, stageHash, type App, type Screen } from '../app';
import { CLASS_ORDER, levelCode, levelTitle, opCard, opDetail } from '../components';
import { appBar } from './shell';

/**
 * Class filter, card grid and detail panel, shared by the squad screen and the archive.
 * Cards are built once; selecting only patches classes, so tapping stays instant on phones.
 */
export function operatorBrowser(
  ops: OperatorDef[],
  opts: {
    /** 1-based position in the squad, 0 = not picked. */
    orderOf?: (d: OperatorDef) => number;
    onToggle?: (d: OperatorDef) => void;
    skillOf?: (d: OperatorDef) => number;
    onSkill?: (d: OperatorDef, i: number) => void;
  },
): { filters: HTMLElement; grid: HTMLElement; detail: HTMLElement; refresh(): void; focus(d: OperatorDef): void } {
  let filter: OperatorClass | 'all' = 'all';
  let focused: OperatorDef | undefined = ops[0];
  let detailKey = '';
  const grid = h('div.grid-cards');
  const detail = h('aside.opdetail');
  const filters = h('div.filters');

  const cards = ops.map((d) => {
    const order = h('div.order', { hidden: true });
    const el = opCard(d, {
      onClick: () => {
        haptic('tick');
        focused = d;
        opts.onToggle?.(d);
        refresh();
      },
    });
    el.appendChild(order);
    return { d, el, order };
  });
  grid.append(...cards.map((c) => c.el));

  const chips: { key: OperatorClass | 'all'; el: HTMLElement }[] = [
    { key: 'all' as const, el: h('button.chip.all', '全部') },
    ...CLASS_ORDER.filter((c) => ops.some((o) => o.class === c)).map((c) => ({
      key: c,
      el: h('button.chip', { title: CLASS_NAME[c] }, imgEl(CLASS_ICON[c]), h('span', CLASS_NAME[c])),
    })),
  ];
  for (const c of chips) c.el.onclick = () => ((filter = c.key), refresh());
  filters.append(...chips.map((c) => c.el));

  function refresh(): void {
    for (const c of chips) c.el.classList.toggle('on', c.key === filter);
    for (const c of cards) {
      const n = opts.orderOf?.(c.d) ?? 0;
      c.el.hidden = filter !== 'all' && c.d.class !== filter;
      c.el.classList.toggle('selected', n > 0);
      c.el.classList.toggle('focus', c.d === focused);
      c.order.hidden = n === 0;
      c.order.textContent = String(n);
    }
    const skill = focused ? (opts.skillOf?.(focused) ?? 0) : 0;
    const key = `${focused?.id}:${skill}`;
    if (key === detailKey) return;
    const sameOp = detailKey.startsWith(`${focused?.id}:`);
    detailKey = key;
    const f = focused;
    detail.replaceChildren(
      f ? opDetail(f, skill, opts.onSkill ? (i) => (haptic('tick'), opts.onSkill!(f, i), refresh()) : undefined) : h('p.muted', { style: 'padding:20px' }, '没有干员'),
    );
    if (!sameOp) detail.scrollTop = 0;
  }
  refresh();
  return {
    filters,
    grid,
    detail,
    refresh,
    focus(d) {
      focused = d;
      refresh();
    },
  };
}

export function squadScreen(app: App, level: LevelDef): Screen {
  const ops = availableOperators(app, level);
  const byId = new Map(ops.map((d) => [d.id, d]));
  let squad: SquadMember[] = loadSquad(app, level);
  const count = h('div.count');
  const slots = h('div.squad-slots');
  const start = h<HTMLButtonElement>('button.btn.primary.big', { onclick: () => begin() }, h('span.zh', '开始模拟'), h('span.en', 'Deploy'));

  const update = () => {
    count.replaceChildren(String(squad.length), h('small', `/${level.squadSize}`));
    start.disabled = squad.length === 0;
    slots.replaceChildren(
      ...Array.from({ length: level.squadSize }, (_, i) => {
        const d = squad[i] && byId.get(squad[i].id);
        return d
          ? h('button.slot', { style: { '--oc': d.color ?? '#777' }, title: d.name, onclick: () => browser.focus(d) }, imgEl(opIcon(d)))
          : h('span.slot.empty');
      }),
    );
    saveSquad(level, squad);
  };

  const browser = operatorBrowser(ops, {
    orderOf: (d) => squad.findIndex((m) => m.id === d.id) + 1,
    onToggle: (d) => {
      const i = squad.findIndex((m) => m.id === d.id);
      if (i >= 0) squad.splice(i, 1);
      else if (squad.length >= level.squadSize) {
        haptic('reject');
        toast(`编队已满（最多 ${level.squadSize} 人）`, 'error');
      } else squad.push({ id: d.id, skill: 0 });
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
    'div.screen.squad-screen',
    appBar({ back: () => app.go(stageHash(level)), zh: `编队 · ${levelCode(level)} ${levelTitle(level)}`, en: 'Squad' }),
    h('div.roster', browser.filters, browser.grid, browser.detail),
    h(
      'footer.squad-bar',
      count,
      slots,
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
  return { el, back: () => (app.go(stageHash(level)), true) };
}
