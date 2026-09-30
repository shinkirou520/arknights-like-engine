import { manualSections } from '../../manual/manual';
import { h } from '../../ui/dom';
import { renderMarkdown } from '../../ui/markdown';
import type { App, Screen } from '../app';
import { page } from './shell';

/** In-game manual; `#/manual/<section>` opens a section directly. */
export function manualScreen(app: App, sectionId?: string): Screen {
  const sections = manualSections();
  const body = h('article.manual-body');
  const toc = h('nav.manual-toc');
  const show = (id: string) => {
    const s = sections.find((x) => x.id === id) ?? sections[0];
    body.innerHTML = renderMarkdown(s.md);
    toc.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.id === s.id));
    history.replaceState(null, '', `#/manual/${s.id}`);
    body.scrollTop = 0;
  };
  toc.append(...sections.map((s) => h('button', { dataset: { id: s.id }, onclick: () => show(s.id) }, s.title)));
  show(sectionId ?? sections[0].id);
  return { el: page(app, 'manual', h('div.manual', toc, body)) };
}
