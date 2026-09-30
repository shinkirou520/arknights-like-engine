import { SnapshotFullError, type SnapshotList, type SnapshotMeta } from '../../data/source';
import { h, modal, toast } from '../../ui/dom';
import { imgEl } from '../../ui/icons';
import type { App, Screen } from '../app';
import { exportAll, importFiles, page } from './shell';

const fmtTime = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fmtSize = (b: number) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const defaultName = () => `快照 ${fmtTime(new Date().toISOString()).slice(5)}`;

function confirmBox(title: string, text: string, okLabel: string, danger = false): Promise<boolean> {
  let ok = false;
  return modal(title, (close) => ({
    body: h('p', { style: 'margin:0;line-height:1.8;color:var(--text-2)' }, text),
    footer: [
      h('button.btn', { onclick: close }, '取消'),
      h(`button.btn${danger ? '.danger' : '.primary'}`, { onclick: () => ((ok = true), close()) }, okLabel),
    ],
  })).then(() => ok);
}

/** Snapshot management: up to five full copies of all content, restorable in one click. */
export function snapshotScreen(app: App): Screen {
  const body = h('div.snap-page');
  const nameInput = h<HTMLInputElement>('input.snap-name', { placeholder: defaultName(), maxlength: 60 });
  let busy = false;

  async function run(label: string, fn: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    body.classList.add('busy');
    try {
      await fn();
    } catch (err) {
      toast(`${label}失败：${(err as Error).message}`, 'error', 5000);
    } finally {
      busy = false;
      body.classList.remove('busy');
      await render();
    }
  }

  async function create(list: SnapshotList): Promise<void> {
    const name = nameInput.value.trim() || defaultName();
    let replace = false;
    if (list.snapshots.length >= list.max) {
      const oldest = list.snapshots[list.snapshots.length - 1];
      if (!(await confirmBox('快照已满', `最多保存 ${list.max} 个快照。继续将删除最早的「${oldest.name}」（${fmtTime(oldest.createdAt)}），然后创建新快照。`, '删除最早并创建', true))) return;
      replace = true;
    }
    await run('创建快照', async () => {
      try {
        await app.source.createSnapshot(name, replace);
      } catch (err) {
        if (err instanceof SnapshotFullError) throw new Error('快照已满，请先删除一个');
        throw err;
      }
      nameInput.value = '';
      toast(`已创建快照「${name}」`);
    });
  }

  async function restore(s: SnapshotMeta): Promise<void> {
    const ok = await confirmBox(
      '恢复快照',
      `将用「${s.name}」中的内容替换当前所有干员、敌人、关卡和编队配置。当前状态会自动保存为「恢复前备份」，可以随时撤销。通关记录不受影响。`,
      '恢复',
    );
    if (!ok) return;
    await run('恢复快照', async () => {
      await app.source.restoreSnapshot(s.id);
      await app.reload();
      toast(`已恢复「${s.name}」`);
    });
  }

  async function remove(s: SnapshotMeta): Promise<void> {
    if (!(await confirmBox('删除快照', `删除「${s.name}」？删除后无法找回。`, '删除', true))) return;
    await run('删除快照', () => app.source.deleteSnapshot(s.id));
  }

  function slot(s: SnapshotMeta | undefined, index: number): HTMLElement {
    if (!s) return h('div.snap-slot.empty', h('span.idx', String(index + 1).padStart(2, '0')), h('span', '空位'));
    const title = h('div.snap-title', { title: '点击重命名', contenteditable: 'plaintext-only', spellcheck: false }, s.name);
    title.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        title.blur();
      }
    });
    title.addEventListener('blur', () => {
      const name = title.textContent?.trim() ?? '';
      if (name && name !== s.name) void run('重命名', () => app.source.renameSnapshot(s.id, name));
      else title.textContent = s.name;
    });
    return h(
      'div.snap-slot',
      h('span.idx', String(index + 1).padStart(2, '0')),
      h('div.snap-main', title, h('div.snap-time', fmtTime(s.createdAt))),
      h(
        'div.snap-stats',
        h('span', h('b', String(s.counts.operator)), '干员'),
        h('span', h('b', String(s.counts.enemy)), '敌人'),
        h('span', h('b', String(s.counts.level)), '关卡'),
        s.assets ? h('span', h('b', String(s.assets)), '图片') : null,
        h('span.muted', fmtSize(s.bytes)),
      ),
      h('div.snap-actions', h('button.btn.primary.sm', { onclick: () => void restore(s) }, '恢复'), h('button.btn.sm.danger', { onclick: () => void remove(s) }, '删除')),
    );
  }

  async function render(): Promise<void> {
    let list: SnapshotList;
    try {
      list = await app.source.snapshots();
    } catch (err) {
      body.replaceChildren(h('p.muted', `无法读取快照：${(err as Error).message}`));
      return;
    }
    const fileInput = h<HTMLInputElement>('input', { type: 'file', accept: '.json,application/json', multiple: true, hidden: true });
    fileInput.onchange = () => {
      if (fileInput.files?.length) void run('导入', () => importFiles(app, fileInput.files!));
    };
    body.replaceChildren(
      h(
        'header.snap-head',
        h('div.title-block', h('span.zh', '快照'), h('span.en', 'Snapshot')),
        h(
          'p.muted',
          app.source.mode === 'server'
            ? `快照保存全部干员、敌人、关卡、它们使用的上传图片以及编队配置，最多 ${list.max} 个；一键即可全部恢复。通关记录不包含在内。`
            : `浏览器模式：快照保存你导入或创建的内容以及编队配置（内置内容随程序提供），最多 ${list.max} 个。`,
        ),
      ),
      h(
        'div.snap-create.panel',
        nameInput,
        h('span.snap-count', h('b', String(list.snapshots.length)), ` / ${list.max}`),
        h('button.btn.primary', { onclick: () => void create(list) }, imgEl('gi:save', '#141414'), '创建快照'),
      ),
      h('div.snap-slots', Array.from({ length: list.max }, (_, i) => slot(list.snapshots[i], i))),
      list.backup
        ? h(
            'div.snap-backup.panel.plain',
            imgEl('gi:sands-of-time', '#ffd23f'),
            h('div', h('b', '恢复前备份'), h('div.muted', `${list.backup.name} · ${fmtTime(list.backup.createdAt)} · 不占快照位`)),
            h(
              'button.btn.sm',
              {
                onclick: async () => {
                  if (!(await confirmBox('撤销恢复', '回到上次恢复快照之前的状态？', '撤销恢复'))) return;
                  await run('撤销恢复', async () => {
                    await app.source.undoRestore();
                    await app.reload();
                    toast('已撤销上次恢复');
                  });
                },
              },
              '撤销上次恢复',
            ),
          )
        : '',
      h(
        'section.snap-io',
        h('h5', '导入 / 导出', h('span.latin', 'IMPORT · EXPORT')),
        h(
          'div.snap-io-row',
          h('label.btn', imgEl('gi:load'), '导入 JSON', fileInput),
          h('button.btn', { onclick: () => exportAll(app) }, imgEl('gi:save'), '导出全部内容'),
          h('span.muted', `当前：干员 ${app.content.operators.size} · 敌人 ${app.content.enemies.size} · 关卡 ${app.content.levels.size}。导入会逐项校验，同 id 的内容会被覆盖。`),
        ),
        app.issues.length
          ? h('div.issues', h('h4', `${app.issues.length} 项内容未能加载`), app.issues.map((i) => h('div', h('b', i.source), h('pre', i.messages.join('\n')))))
          : null,
      ),
    );
  }

  void render();
  return { el: page(app, 'snapshots', h('div.snap-scroll', body)) };
}
