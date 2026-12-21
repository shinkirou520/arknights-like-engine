import { h } from '../../ui/dom';
import type { App, Screen } from '../app';
import { CLASS_ORDER } from '../components';
import { page } from './shell';
import { operatorBrowser } from './squad';

export function archiveScreen(app: App): Screen {
  const ops = [...app.content.operators.values()].sort(
    (a, b) => CLASS_ORDER.indexOf(a.class) - CLASS_ORDER.indexOf(b.class) || b.rarity - a.rarity,
  );
  let skill = new Map<string, number>();
  const browser = operatorBrowser(ops, {
    skillOf: (d) => skill.get(d.id) ?? 0,
    onSkill: (d, i) => (skill = new Map(skill).set(d.id, i)),
  });
  return { el: page(app, 'operators', h('div.roster', browser.filters, browser.grid, browser.detail)) };
}
