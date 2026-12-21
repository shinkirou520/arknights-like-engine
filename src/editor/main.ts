import '../ui/theme.css';
import '../game/styles/index.css';
import '../ai/panel.css';
import './editor.css';
import { getSource } from '../data/source';
import { onBack } from '../platform';
import { iconUrl } from '../ui/icons';
import { initLevelEditor, openLevelInEditor, refreshLevelEditor } from './level-editor';
import { mountAiPanel } from '../ai/panel';
import { unitEditor, type EditorCtx } from './unit-editor';

type Tab = 'level' | 'operator' | 'enemy';

async function boot(): Promise<void> {
  onBack(() => {
    location.href = 'index.html';
    return true;
  });
  const source = await getSource();
  const ctx: EditorCtx = {
    source,
    content: null!,
    entries: [],
    async reload() {
      const r = await source.load();
      ctx.content = r.content;
      ctx.entries = r.entries;
      refreshLevelEditor();
    },
  };
  await ctx.reload();

  (document.getElementById('logo-icon') as HTMLImageElement).src = iconUrl('gi:quill-ink', '#141414');
  const mode = document.getElementById('mode')!;
  mode.classList.toggle('local', source.mode === 'local');
  mode.querySelector('span')!.textContent = source.mode === 'server' ? '服务器模式 · 保存到 data/' : '保存在本机';

  const mounted = new Set<Tab>();
  const current: Partial<Record<Tab, () => string | null>> = {};
  let active: Tab = 'level';
  const show = (tab: Tab) => {
    active = tab;
    for (const t of ['level', 'operator', 'enemy'] as Tab[]) {
      document.getElementById(`tab-${t}`)!.hidden = t !== tab;
      document.querySelector(`[data-tab="${t}"]`)!.classList.toggle('on', t === tab);
    }
    if (!mounted.has(tab)) {
      mounted.add(tab);
      if (tab === 'level') initLevelEditor(ctx);
      else {
        const ed = unitEditor(ctx, tab);
        current[tab] = ed.current;
        document.getElementById(`tab-${tab}`)!.appendChild(ed.el);
      }
    } else if (tab === 'level') refreshLevelEditor();
    // The level canvas needs a redraw once visible.
    window.dispatchEvent(new Event('resize'));
  };
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => {
    b.onclick = () => {
      history.replaceState(null, '', `#${b.dataset.tab}`);
      show(b.dataset.tab as Tab);
    };
  });
  mountAiPanel(
    {
      source,
      content: () => ctx.content,
      entries: () => ctx.entries,
      reload: () => ctx.reload(),
      focus: () => {
        if (active === 'level') return undefined;
        const id = current[active]?.();
        return id ? { kind: active, id } : undefined;
      },
    },
    document.getElementById('btn-ai')!,
  );
  window.addEventListener('ak:open-level', (e) => {
    history.replaceState(null, '', '#level');
    show('level');
    openLevelInEditor((e as CustomEvent<string>).detail);
  });
  window.addEventListener('hashchange', () => {
    const t = location.hash.slice(1) as Tab;
    if (['level', 'operator', 'enemy'].includes(t) && t !== active) show(t);
  });
  const initial = location.hash.slice(1) as Tab;
  show(['level', 'operator', 'enemy'].includes(initial) ? initial : 'level');
}

void boot();
