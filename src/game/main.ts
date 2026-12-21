import '../ui/theme.css';
import './styles/index.css';
import { getSource } from '../data/source';
import { onBack } from '../platform';
import { h } from '../ui/dom';
import type { App, Screen } from './app';
import { archiveScreen } from './screens/archive';
import { battleScreen } from './screens/battle/index';
import { homeScreen } from './screens/home';
import { manualScreen } from './screens/manual';
import { snapshotScreen } from './screens/snapshots';
import { squadScreen } from './screens/squad';

const root = document.getElementById('app')!;
let current: Screen | null = null;

async function boot(): Promise<void> {
  // Old editor links used ?level=<id>.
  const legacy = new URLSearchParams(location.search).get('level');
  if (legacy) history.replaceState(null, '', `${location.pathname}#/battle/${encodeURIComponent(legacy)}`);

  const source = await getSource();
  const app: App = {
    source,
    content: null!,
    issues: [],
    entries: [],
    records: {},
    async reload() {
      const r = await source.load();
      app.content = r.content;
      app.issues = r.issues;
      app.entries = r.entries;
      app.records = await source.records().catch(() => ({}));
    },
    go(hash) {
      if (location.hash === hash) route(app);
      else location.hash = hash;
    },
  };
  await app.reload();
  // Back: whatever the screen handles, then the stage select, then leave the app.
  onBack(() => {
    if (current?.back?.()) return true;
    if (/^#?\/?(stage\/.*)?$/.test(location.hash)) return false;
    app.go('#/');
    return true;
  });
  window.addEventListener('hashchange', () => route(app));
  route(app);
}

function route(app: App): void {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  current?.destroy?.();
  root.replaceChildren();
  const [page, id] = parts;
  const level = id ? app.content.levels.get(id) : undefined;
  if (page === 'squad' && level) current = squadScreen(app, level);
  else if (page === 'battle' && level) current = battleScreen(app, level);
  else if (page === 'operators') current = archiveScreen(app);
  else if (page === 'manual') current = manualScreen(app, id);
  else if (page === 'snapshots') current = snapshotScreen(app);
  else if (page === 'sandbox') current = homeScreen(app, id, 'sandbox');
  else current = homeScreen(app, page === 'stage' ? id : undefined, 'main');
  root.appendChild(current.el);
}

boot().catch((err) => {
  console.error(err);
  root.appendChild(h('div', { style: 'padding:40px' }, `启动失败：${(err as Error).message}`));
});
