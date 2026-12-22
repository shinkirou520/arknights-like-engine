import { detectKind, type ContentKind } from '../../data/registry';
import { ContentPack } from '../../data/schema';
import { appVersion, isApp, saveJsonFile } from '../../platform';
import { h, toast } from '../../ui/dom';
import { imgEl } from '../../ui/icons';
import type { App } from '../app';

export type NavKey = 'operation' | 'sandbox' | 'operators' | 'snapshots' | 'manual';

/** Top bar of full-screen tasks (squad): back, title, then whatever the screen adds. */
export function appBar(opts: { back: () => void; zh: string; en: string }, ...extra: (Node | null)[]): HTMLElement {
  return h(
    'header.appbar',
    h('button.back', { onclick: opts.back, title: '返回', 'aria-label': '返回' }, imgEl('gi:plain-arrow')),
    h('div.title-block.sm', h('span.zh', opts.zh), h('span.en', opts.en)),
    h('div.spacer'),
    ...extra,
  );
}

const NAV: { key: NavKey | 'editor'; zh: string; en: string; icon: string; hash: string }[] = [
  { key: 'operation', zh: '作战', en: 'Operation', icon: 'gi:crossed-swords', hash: '#/' },
  { key: 'sandbox', zh: '沙盒', en: 'Sandbox', icon: 'gi:target-dummy', hash: '#/sandbox' },
  { key: 'operators', zh: '干员', en: 'Operators', icon: 'gi:id-card', hash: '#/operators' },
  { key: 'snapshots', zh: '快照', en: 'Snapshots', icon: 'gi:backward-time', hash: '#/snapshots' },
  { key: 'manual', zh: '说明书', en: 'Manual', icon: 'gi:white-book', hash: '#/manual' },
  { key: 'editor', zh: '编辑器', en: 'Editor', icon: 'gi:tinker', hash: '' },
];

/** Navigation rail: logo, sections, storage mode and credits. Icons only on phones. */
export function navBar(app: App, active: NavKey): HTMLElement {
  const local = app.source.mode === 'local';
  return h(
    'nav.rail',
    h('a.logo', { href: '#/' }, h('div.mark', imgEl('gi:cube', '#141414')), h('div.title-block.sm', h('span.zh', '方舟'), h('span.en', 'Simulator'))),
    h(
      'div.rail-items',
      NAV.map((n) =>
        h(
          `button${n.key === active ? '.on' : ''}`,
          {
            title: n.zh,
            'aria-current': n.key === active ? 'page' : undefined,
            onclick: () => (n.key === 'editor' ? (location.href = 'editor.html') : app.go(n.hash)),
          },
          imgEl(n.icon),
          h('span.zh', n.zh),
        ),
      ),
    ),
    h(
      'div.rail-foot',
      h(
        `div.mode${local ? '.local' : ''}`,
        { title: local ? '内容保存在本机' : '内容保存到服务器 data/ 目录' },
        h('i'),
        h('span', isApp ? `应用版 ${appVersion() ?? ''}` : local ? '浏览器模式' : '服务器模式'),
      ),
      h('div.credit', '图标 game-icons.net（CC BY 3.0）'),
    ),
  );
}

/** Standard page: navigation rail plus content. */
export function page(app: App, active: NavKey, body: HTMLElement): HTMLElement {
  return h('div.screen.hub', navBar(app, active), h('main.hub-main', body));
}

/** Import single files or packs; every entry goes through the same validation as the editor. */
export async function importFiles(app: App, files: FileList): Promise<void> {
  let ok = 0;
  const errors: string[] = [];
  const save = async (kind: ContentKind, data: unknown, label: string) => {
    const id = (data as { id?: unknown })?.id;
    if (typeof id !== 'string') {
      errors.push(`${label}: 缺少 id`);
      return;
    }
    const r = await app.source.save(kind, data as { id: string });
    if (r.ok) ok++;
    else errors.push(`${label}: ${r.errors.join('；')}`);
  };
  for (const file of Array.from(files)) {
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch (err) {
      errors.push(`${file.name}: JSON 解析失败 ${(err as Error).message}`);
      continue;
    }
    const kind = detectKind(data);
    if (kind === 'pack') {
      const p = ContentPack.parse(data);
      // Order matters: levels reference operators and enemies.
      for (const d of p.operators) await save('operator', d, file.name);
      for (const d of p.enemies) await save('enemy', d, file.name);
      for (const d of p.levels) await save('level', d, file.name);
    } else if (kind) await save(kind, data, file.name);
    else errors.push(`${file.name}: 无法识别内容类型`);
  }
  if (ok) toast(`已导入 ${ok} 项内容`);
  for (const e of errors) toast(e, 'error', 6000);
  await app.reload();
}

/** Download every operator, enemy and level as one pack file (re-importable). */
export function exportAll(app: App): void {
  const pick = (kind: ContentKind) =>
    app.entries.filter((e) => e.kind === kind && !(e.data as { id?: string }).id?.startsWith('editor-playtest')).map((e) => e.data);
  const pack = { operators: pick('operator'), enemies: pick('enemy'), levels: pick('level') };
  const d = new Date();
  saveJsonFile(`content-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`, pack);
}
