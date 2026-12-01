import type { BattleEvent } from '../../../core/events';
import { h } from '../../../ui/dom';
import { CLASS_NAME, imgEl, STAT_ICON, UI_ICON } from '../../../ui/icons';
import { deckCard, levelCode, levelTitle } from '../../components';
import { setClass, setHidden, setStyle, setText, type BattleCtx } from './shared';

export interface Hud {
  /** Top-centre plates (kills, life). */
  top: HTMLElement;
  /** Bottom-right: cost and deploy deck. */
  bottom: HTMLElement;
  hint: HTMLElement;
  bossBar: HTMLElement;
  /** Deck card per operator id. */
  cards: Map<string, HTMLElement>;
  buildDeck(onCardDown: (opId: string, e: PointerEvent) => void): void;
  update(): void;
  onEvents(events: BattleEvent[]): void;
  intro(): void;
  flash(text: string, ms?: number): void;
}

interface CardRefs {
  el: HTMLElement;
  cd: HTMLElement;
  key: HTMLElement;
}

export function createHud(ctx: BattleCtx): Hud {
  const { session, level, app } = ctx;
  const killsV = h('span.v');
  const killsOf = h('small');
  const lifeV = h('span.v');
  const lifePlate = h('div.plate.life', imgEl(UI_ICON.life, '#7cc4ff'), lifeV);
  const costV = h('span.v');
  const costBar = h('i');
  const deployLeft = h('b');
  const deck = h('div.deck');
  const hint = h('div.hud.hint');
  const bossBar = h('div.hud.boss-bar', { hidden: true });
  const cards = new Map<string, HTMLElement>();
  const refs = new Map<string, CardRefs>();
  let flashMsg: { text: string; until: number } | null = null;
  let lastLife = session.battle.life;
  let lastGen = session.generation;

  const top = h('div.hud.hud-tc', h('div.plate', imgEl(UI_ICON.enemy, '#ff8a8a'), h('span.v', killsV, killsOf)), lifePlate);
  const bottom = h(
    'div.hud.hud-br',
    h('div.cost-row', h('div.deploy-left', '剩余可放置角色', deployLeft), h('div.cost-plate', imgEl(STAT_ICON.cost, '#ffffff'), costV, h('div.bar', costBar))),
    deck,
  );

  function buildDeck(onCardDown: (opId: string, e: PointerEvent) => void): void {
    cards.clear();
    refs.clear();
    deck.replaceChildren(
      ...session.battle.slots.map((slot, i) => {
        const c = deckCard(slot.def);
        const skill = slot.def.skills[slot.skillIndex];
        c.title = `${slot.def.name}（${CLASS_NAME[slot.def.class]}）${skill ? `\n技能：${skill.name}` : ''}${i < 9 ? `\n快捷键 ${i + 1}` : ''}`;
        c.addEventListener('pointerdown', (e) => onCardDown(slot.def.id, e));
        const key = h('div.key', i < 9 ? String(i + 1) : '');
        c.appendChild(key);
        cards.set(slot.def.id, c);
        refs.set(slot.def.id, { el: c, cd: c.querySelector<HTMLElement>('.cd')!, key });
        return c;
      }),
    );
  }

  function update(): void {
    const b = session.battle;
    const sel = ctx.sel;
    setText(costV, String(Math.floor(b.cost + 1e-9)));
    // Transform, not width: no layout for a bar that changes every frame.
    const frac = b.cost >= b.level.maxCost ? 1 : b.cost % 1;
    setStyle(costBar, 'transform', `scaleX(${Math.round(frac * 200) / 200})`);
    setText(deployLeft, String(b.level.deployLimit - b.deployedCount));
    if (b.sandbox) {
      setText(killsV, `击败 ${b.kills}`);
      setText(killsOf, '');
      setText(lifeV, '∞');
    } else {
      setText(killsV, String(b.kills + b.leaked));
      setText(killsOf, `/${b.totalEnemies}`);
      setText(lifeV, String(b.life));
    }
    if (session.generation !== lastGen) {
      lastGen = session.generation;
      lastLife = b.life;
    }
    if (b.life < lastLife) {
      // Web Animations: restarts without the forced reflow of the remove/add-class trick.
      lifeV.animate([{ transform: 'scale(1)', color: '#ea4a50' }, { transform: 'scale(1.3)', color: '#ea4a50', offset: 0.3 }, { transform: 'scale(1)' }], {
        duration: 500,
      });
    }
    lastLife = b.life;

    for (const slot of b.slots) {
      const r = refs.get(slot.def.id);
      if (!r) continue;
      const reason = b.canDeployIgnoringTile(slot.def.id);
      setClass(r.el, 'deployed', !!slot.unit);
      setClass(r.el, 'poor', reason === '费用不足');
      setClass(r.el, 'limit', reason === '已达部署上限');
      setClass(r.el, 'active', sel.mode.kind !== 'idle' && sel.mode.opId === slot.def.id);
      setClass(r.el, 'selected', !!slot.unit && slot.unit.uid === sel.op);
      setHidden(r.cd, slot.cooldown <= 0);
      if (slot.cooldown > 0) setText(r.cd, slot.cooldown.toFixed(slot.cooldown < 10 ? 1 : 0));
    }

    if (flashMsg && performance.now() > flashMsg.until) flashMsg = null;
    const m = sel.mode;
    setText(
      hint,
      flashMsg
        ? flashMsg.text
        : m.kind === 'placing'
          ? m.dragging
            ? '拖到绿色格子上松开 · 右键 / Esc 取消'
            : '点击绿色格子放置 · 右键 / Esc 取消'
          : m.kind === 'aiming'
            ? '向攻击方向拖动后松开 · 方向键 / Q E 旋转 + Enter 确认'
            : session.paused
              ? '已暂停 · 空格继续 · . 单步'
              : '',
    );
    updateBossBar();
  }

  function updateBossBar(): void {
    const boss = session.battle.enemies.find((e) => e.def.level === 'boss');
    setHidden(bossBar, !boss);
    if (!boss) return;
    const key = `${session.generation}:${boss.uid}:${boss.phase}`;
    if (bossBar.dataset.key !== key) {
      bossBar.dataset.key = key;
      const phase = boss.phase > 0 ? boss.baseDef.phases[boss.phase - 1] : undefined;
      bossBar.replaceChildren(
        h(
          'div.nm',
          h('b', boss.def.name, phase?.name ? ` · ${phase.name}` : ''),
          boss.phaseCount > 1 ? h('span.pips', Array.from({ length: boss.phaseCount }, (_, i) => h(`i${i <= boss.phase ? '.on' : ''}`))) : null,
          h('span.num'),
        ),
        h('div.bar', h('i.hp'), h('i.sh')),
      );
    }
    const hp = Math.max(0, Math.min(1, boss.hp / boss.maxHp));
    const sh = Math.min(1 - hp, boss.shieldTotal() / boss.maxHp);
    setStyle(bossBar.querySelector<HTMLElement>('i.hp')!, 'transform', `scaleX(${hp.toFixed(3)})`);
    setStyle(bossBar.querySelector<HTMLElement>('i.sh')!, 'transform', `translateX(${(hp * 100).toFixed(2)}%) scaleX(${sh.toFixed(3)})`);
    setText(bossBar.querySelector('.num')!, boss.untargetable ? '转换中…' : `${Math.ceil(boss.hp)} / ${Math.round(boss.maxHp)}`);
  }

  function banner(el: HTMLElement, ms: number): void {
    ctx.overlay.appendChild(el);
    setTimeout(() => el.remove(), ms);
  }

  function onEvents(events: BattleEvent[]): void {
    for (const e of events) {
      if (e.type === 'spawn' && app.content.enemies.get(e.enemy)?.level === 'boss') {
        banner(h('div.hud.warning', h('div', h('b', 'WARNING'), h('span', '强 敌 出 现'))), 2700);
      } else if (e.type === 'phase') {
        const roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'][e.phase - 1] ?? String(e.phase);
        banner(
          h('div.hud.warning.phase', h('div', h('b', `PHASE ${roman}`), h('span', e.name ? `${e.name} · ${e.phase}/${e.total}` : `第 ${e.phase} 阶段`))),
          2700,
        );
      }
    }
  }

  function intro(): void {
    const en = level.category === 'sandbox' ? 'SANDBOX TEST' : 'SIMULATION START';
    banner(h('div.hud.intro', h('div.box', h('div.en', en), h('div.zh', `${levelCode(level)}  ${levelTitle(level)}`))), 2300);
  }

  return {
    top,
    bottom,
    hint,
    bossBar,
    cards,
    buildDeck,
    update,
    onEvents,
    intro,
    flash(text, ms = 1200) {
      flashMsg = { text, until: performance.now() + ms };
    },
  };
}
