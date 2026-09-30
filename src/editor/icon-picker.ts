import { source } from '../data/source';
import { h, modal, toast } from '../ui/dom';
import { iconUrl, isGameIcon } from '../ui/icons';

const SUGGEST = ['sword', 'shield', 'bow', 'staff', 'helm', 'skull', 'fire', 'ice', 'lightning', 'heal', 'wolf', 'robot', 'dragon', 'mask', 'crossbow', 'hammer'];

/**
 * Choose an icon: search game-icons.net, upload an image, or paste a URL.
 * Resolves to an IconRef (`gi:name` or URL), or null if cancelled.
 */
export function pickIcon(current?: string, tint = '#ffffff'): Promise<string | null> {
  let chosen: string | null = null;
  return modal('选择图标', (close) => {
    const results = h('div.icon-grid');
    const search = h<HTMLInputElement>('input', { placeholder: '搜索英文关键词，例如 sword / dragon / heal', value: current && isGameIcon(current) ? current.slice(3) : '' });
    const url = h<HTMLInputElement>('input', { placeholder: 'https://… 或 /assets/…', value: current && !isGameIcon(current) && !current.startsWith('data:') ? current : '' });
    const file = h<HTMLInputElement>('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml', hidden: true });
    const status = h('span.muted');
    let timer: ReturnType<typeof setTimeout> | undefined;

    const choose = (ref: string) => {
      chosen = ref;
      close();
    };

    const run = async () => {
      status.textContent = '搜索中…';
      try {
        const names = await source().searchIcons(search.value.trim());
        status.textContent = `${names.length} 个结果`;
        results.replaceChildren(
          ...names.map((n) =>
            h(
              'button.icon-cell',
              { title: n, onclick: () => choose(`gi:${n}`) },
              h('img', { src: iconUrl(`gi:${n}`, tint), loading: 'lazy', alt: n }),
              h('span', n),
            ),
          ),
        );
      } catch (err) {
        status.textContent = `搜索失败：${(err as Error).message}`;
      }
    };
    search.oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(run, 250);
    };
    file.onchange = async () => {
      const f = file.files?.[0];
      if (!f) return;
      status.textContent = '上传中…';
      try {
        choose(await source().uploadImage(f));
        toast(source().mode === 'server' ? '图片已上传到服务器' : '图片已保存在浏览器中');
      } catch (err) {
        status.textContent = `上传失败：${(err as Error).message}`;
      }
    };
    void run();
    return {
      body: h(
        'div.picker',
        h('div.row', search, status),
        h('div.chips', SUGGEST.map((w) => h('span.chip', { onclick: () => ((search.value = w), run()) }, w))),
        results,
        h('div.rule'),
        h('div.row', h('b', '自定义图片'), h('label.btn.sm', '上传图片…', file), url, h('button.btn.sm', { onclick: () => url.value.trim() && choose(url.value.trim()) }, '使用链接')),
        h('p.muted', { style: 'font-size:12px;margin:6px 0 0' }, '图标来自 game-icons.net（CC BY 3.0）。上传的图片会作为干员/敌人头像，推荐正方形 PNG / WebP。'),
      ),
      footer: [
        current ? h('button.btn.danger', { onclick: () => choose('') }, '清除（使用默认）') : null,
        h('button.btn', { onclick: close }, '取消'),
      ].filter(Boolean) as HTMLElement[],
    };
  }).then(() => chosen);
}
