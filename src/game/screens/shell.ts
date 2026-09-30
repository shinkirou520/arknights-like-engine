import { detectKind, type ContentKind } from '../../data/registry';
import { ContentPack } from '../../data/schema';
import { h, toast } from '../../ui/dom';
import { imgEl } from '../../ui/icons';
import type { App } from '../app';

export type NavKey = 'operation' | 'sandbox' | 'operators' | 'snapshots' | 'manual';

export function appBar(app: App, extra: (Node | null)[] = []): HTMLElement {
  return h(
    'header.appbar',
    h('a.logo', { href: '#/' }, h('div.mark', imgEl('gi:cube', '#141414')), h('div.title-block.sm', h('span.zh', '方舟'), h('span.en', 'Tactical Simulator'))),
    h('div.spacer'),
    ...extra,
    h(
      `div.mode${app.source.mode === 'local' ? '.local' : ''}`,
      { title: app.source.mode === 'server' ? '内容保存到服务器 data/ 目录' : '未检测到服务器：内容保存在浏览器中' },
      h('i'),
      app.source.mode === 'server' ? '服务器模式' : '浏览器模式',
    ),
  );
}

export function navBar(app: App, active: NavKey): HTMLElement {
  const item = (key: NavKey | 'editor', zh: string, en: string, go: () => void) =>
    h(`button${key === active ? '.on' : ''}`, { onclick: go }, h('span.zh', zh), h('span.en', en));
  return h(
    'nav.nav',
    item('operation', '作战', 'OPERATION', () => app.go('#/')),
    item('sandbox', '沙盒', 'SANDBOX', () => app.go('#/sandbox')),
    item('operators', '干员', 'OPERATORS', () => app.go('#/operators')),
    item('snapshots', '快照', 'SNAPSHOT', () => app.go('#/snapshots')),
    item('manual', '说明书', 'MANUAL', () => app.go('#/manual')),
    item('editor', '编辑器', 'EDITOR', () => (location.href = 'editor.html')),
    h('div.grow'),
    h('div.credit', '图标：game-icons.net', h('br'), 'CC BY 3.0 · Lorc, Delapouite 等'),
  );
}

/** Standard page: app bar, left navigation, content. */
export function page(app: App, active: NavKey, body: HTMLElement, extra: (Node | null)[] = []): HTMLElement {
  return h('div.screen', appBar(app, extra), h('div.page', navBar(app, active), body));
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
  const blob = new Blob([`${JSON.stringify(pack, null, 2)}\n`], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const d = new Date();
  a.download = `arknights-content-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}
