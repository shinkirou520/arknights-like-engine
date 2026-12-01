import { TICK_RATE } from '../../../core/battle';
import { h } from '../../../ui/dom';
import { CLASS_ICON, imgEl } from '../../../ui/icons';
import { diamonds } from '../../components';
import { QUALITY_DPR, QUALITY_NAME, type BattleCtx, type Quality } from './shared';

/** End-of-battle screen with per-operator statistics. */
export function showResult(ctx: BattleCtx, onExport: () => void): HTMLElement {
  const { session, app, level } = ctx;
  const b = session.battle;
  const won = b.status === 'won';
  const rows = [...session.tally.entries()].sort((x, y) => y[1].dmg + y[1].heal - (x[1].dmg + x[1].heal));
  const max = Math.max(1, ...rows.map(([, r]) => Math.max(r.dmg, r.heal)));
  const box = h(
    `div.result.${b.status}`,
    h(
      'div.l',
      h('div.en', won ? 'MISSION ACCOMPLISHED' : 'MISSION FAILED'),
      h('div.zh', won ? (b.stars === 3 ? '完美作战' : '作战成功') : '作战失败'),
      diamonds(b.stars),
      h(
        'div.meta',
        h('div', h('b', `${b.time.toFixed(1)}s`), '作战用时'),
        h('div', h('b', `${b.kills}/${b.totalEnemies}`), '击败敌人'),
        h('div', h('b', `${b.life}/${b.level.lifePoints}`), '剩余生命'),
        h('div', h('b', String(session.executed)), '指令数'),
      ),
      h(
        'div.actions',
        h('button.btn.primary.big', { onclick: () => ctx.restart(false) }, h('span.zh', '再次作战'), h('span.en', 'RETRY')),
        h(
          'button.btn',
          {
            style: 'height:64px',
            title: '回到结束前 10 秒并暂停，可以逐帧查看或从那里改变指令',
            onclick: () => {
              box.remove();
              session.paused = true;
              ctx.seek(Math.max(0, b.tickCount - 10 * TICK_RATE));
            },
          },
          '回溯 -10s',
        ),
        h('button.btn', { style: 'height:64px', onclick: onExport }, '导出方案'),
        h('button.btn', { style: 'height:64px', onclick: () => app.go(`#/squad/${encodeURIComponent(level.id)}`) }, '调整编队'),
        h('button.btn', { style: 'height:64px', onclick: () => ctx.exit() }, '返回'),
      ),
    ),
    h(
      'div.r',
      h('h4', '作战记录', h('span.latin', 'BATTLE RECORD')),
      h(
        'div.statlist',
        rows.length
          ? rows.map(([id, r]) => {
              const d = app.content.operators.get(id)!;
              return h(
                'div.statrow',
                imgEl(d.icon ?? CLASS_ICON[d.class], '#ffffff'),
                h('div', h('b', d.name), h('div.muted', { style: 'font-size:11px' }, `承受 ${Math.round(r.taken)}`)),
                h(
                  'div.bars',
                  h('div', h('i', { style: { width: `${(r.dmg / max) * 100}%` } }), Math.round(r.dmg)),
                  r.heal > 0 ? h('div', h('i.heal', { style: { width: `${(r.heal / max) * 100}%` } }), `+${Math.round(r.heal)}`) : null,
                ),
              );
            })
          : h('p.muted', '没有部署干员'),
      ),
    ),
  );
  ctx.overlay.appendChild(box);
  return box;
}

/** Pause menu (Esc / ☰). */
export function openMenu(ctx: BattleCtx): void {
  const { session, level, app } = ctx;
  if (ctx.overlay.querySelector('.pause-veil')) return;
  const wasPaused = session.paused;
  session.paused = true;
  const close = () => {
    veil.remove();
    session.paused = wasPaused;
  };
  const quality = h(
    'div.seg',
    (Object.keys(QUALITY_DPR) as Quality[]).map((q) =>
      h(
        `button${ctx.prefs.quality === q ? '.on' : ''}`,
        {
          onclick: (e: Event) => {
            ctx.prefs.quality = q;
            ctx.savePrefs();
            ctx.invalidateLayout();
            for (const btn of quality.children) btn.classList.toggle('on', btn === e.currentTarget);
          },
        },
        QUALITY_NAME[q],
      ),
    ),
  );
  const veil = h(
    'div.pause-veil',
    h(
      'div.box.panel',
      h('div.title-block', h('span.zh', '暂停'), h('span.en', 'Paused')),
      h('div.rule'),
      h('button.btn', { onclick: close }, '继续'),
      h('button.btn', { onclick: () => (veil.remove(), ctx.seek(0), (session.paused = wasPaused)) }, '从头回放（保留指令）'),
      h('button.btn', { onclick: () => (veil.remove(), ctx.restart(false)) }, '重新开始（清空指令）'),
      h('button.btn', { onclick: () => app.go(`#/squad/${encodeURIComponent(level.id)}`) }, '调整编队'),
      h('div.menu-row', h('span.muted', '画质'), quality, h('span.muted.small', '低画质降低分辨率，适合低性能设备')),
      h('button.btn.danger', { onclick: () => ctx.exit() }, level.category === 'sandbox' ? '退出测试' : '退出模拟'),
    ),
  );
  veil.addEventListener('pointerdown', (e) => e.target === veil && close());
  ctx.overlay.appendChild(veil);
}
