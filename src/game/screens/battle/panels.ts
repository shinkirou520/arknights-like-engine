import { RETREAT_REFUND } from '../../../core/battle';
import type { EnemyUnit, OperatorUnit } from '../../../core/units';
import type { OperatorDef, SkillDef } from '../../../data/schema';
import { haptic } from '../../../platform';
import { h } from '../../../ui/dom';
import { CLASS_ICON, CLASS_NAME, enemyIcon, imgEl, opPortrait, skillIcon, STAT_ICON, UI_ICON } from '../../../ui/icons';
import { rangeMini, skillMeta, stars } from '../../components';
import { setAttr, setClass, setHidden, setStyle, setText, type BattleCtx } from './shared';

export interface Panels {
  opInfo: HTMLElement;
  enemyInfo: HTMLElement;
  ctrl: HTMLElement;
  hiddenChip: HTMLElement;
  update(): void;
  useSkill(): void;
  retreatSelected(): void;
}

type Tag = [cls: string, text: string];

/** Live status chips (stun, shield, slow…) for a unit. */
function statusTags(u: OperatorUnit | EnemyUnit): Tag[] {
  const out: Tag[] = [];
  const names = { stun: '眩晕', root: '束缚', silence: '沉默' } as const;
  for (const [st, left] of u.statuses) out.push(['danger', `${names[st]} ${left.toFixed(1)}s`]);
  const sh = u.shields.length ? u.shieldTotal() : 0;
  if (sh > 0) out.push(['blue', `护盾 ${Math.round(sh)}`]);
  const st = u.stats;
  if (u.side === 'enemy') {
    if (u.untargetable) out.push(['', `转换中 ${u.transition.toFixed(1)}s`]);
    if (st.trend('speed') < 0) out.push(['blue', `减速 ${Math.round((1 - st.get('speed') / Math.max(1e-6, st.getBase('speed'))) * 100)}%`]);
  }
  const dt = st.get('damageTaken');
  if (st.trend('damageTaken') > 0) out.push(['danger', `脆弱 +${Math.round((dt - 1) * 100)}%`]);
  if (st.trend('damageTaken') < 0) out.push(['ok', `减伤 ${Math.round((1 - dt) * 100)}%`]);
  if (st.get('dodge') > 0) out.push(['', `闪避 ${Math.round(st.get('dodge') * 100)}%`]);
  if (st.get('hpRegen') > 0) out.push(['ok', `回复 ${Math.round(st.get('hpRegen'))}/s`]);
  if (u.side === 'operator' && u.skillActive) out.push(['', `技能中 ${u.skillRemaining.toFixed(1)}s`]);
  return out;
}

/**
 * Keeps a chip row in sync without rebuilding it every frame: elements are only recreated when the
 * set of chips changes; their text (timers counting down) is patched in place.
 */
function syncTags(box: HTMLElement, tags: Tag[]): void {
  const shape = tags.map((t) => `${t[0]}:${t[1].split(' ')[0]}`).join('|');
  if (box.dataset.shape !== shape) {
    box.dataset.shape = shape;
    box.replaceChildren(...tags.map(([cls]) => h(`span.tag${cls ? `.${cls}` : ''}`)));
  }
  tags.forEach((t, i) => setText(box.children[i], t[1]));
}

const ENEMY_LEVEL = { elite: '精英', boss: '首领', normal: '普通' } as const;
const IMMUNITY = { stun: '眩晕', root: '束缚', silence: '沉默', slow: '减速' } as const;

export function createPanels(ctx: BattleCtx): Panels {
  const { session, renderer } = ctx;
  const opInfo = h('div.hud.op-info.panel', { hidden: true });
  const enemyInfo = h('div.hud.enemy-info.panel', { hidden: true });
  const ctrl = h('div.op-ctrl', { hidden: true });
  const hiddenChip = h(
    'button.hud.panel-chip',
    {
      hidden: true,
      onclick: () => {
        ctx.prefs.panelsHidden = false;
        ctx.savePrefs();
      },
    },
    h('b', 'TAB'),
    '显示信息面板',
  );
  let panelKey: string | undefined;
  let enemyKey: string | undefined;
  /** Cached value cells of the current panels (no querySelector per frame). */
  let ov: Record<string, HTMLElement> = {};
  let ev: Record<string, HTMLElement> = {};
  let opStatuses: HTMLElement | null = null;
  let enemyStatuses: HTMLElement | null = null;
  let retreatBtn: HTMLElement | null = null;
  let skillBtn: HTMLElement | null = null;
  let skillProg: SVGCircleElement | null = null;
  let skillLabel: HTMLElement | null = null;

  const kv = (icon: string, k: string, cls: string, into: Record<string, HTMLElement>) => {
    const v = h(`span.v.${cls}`);
    into[cls] = v;
    return [h('span.k', imgEl(icon), k), v];
  };

  function set(el: HTMLElement | undefined, v: string, trend: -1 | 0 | 1 = 0): void {
    if (!el) return;
    setText(el, v);
    setClass(el, 'up', trend > 0);
    setClass(el, 'down', trend < 0);
  }

  function useSkill(): void {
    if (ctx.sel.op === undefined) return;
    if (session.activateSkill(ctx.sel.op)) {
      haptic('confirm');
      ctx.sel.op = undefined;
    } else haptic('reject');
  }

  function retreatSelected(): void {
    if (ctx.sel.op === undefined) return;
    session.retreat(ctx.sel.op);
    ctx.sel.op = undefined;
  }

  function buildOpPanel(d: OperatorDef, skill: SkillDef | undefined, op?: OperatorUnit): void {
    ov = {};
    opInfo.style.setProperty('--oc', d.color ?? '#777');
    opStatuses = h('div.statuses');
    opInfo.replaceChildren(
      h(
        'div.hero',
        imgEl(opPortrait(d), '#ffffff'),
        h(
          'div.info',
          stars(d.rarity),
          h('div.nm', d.name),
          h('div.muted', { style: 'display:flex;gap:6px;align-items:center;font-size:12px' }, imgEl(CLASS_ICON[d.class]), CLASS_NAME[d.class], op ? null : ' · 未部署'),
        ),
      ),
      h(
        'div.body',
        opStatuses,
        h(
          'div.kv',
          kv(STAT_ICON.hp, '生命', 'v-hp', ov),
          kv(STAT_ICON.block, '阻挡', 'v-block', ov),
          kv(STAT_ICON.atk, '攻击', 'v-atk', ov),
          kv(STAT_ICON.aspd, '间隔', 'v-aspd', ov),
          kv(STAT_ICON.def, '防御', 'v-def', ov),
          kv(STAT_ICON.res, '法抗', 'v-res', ov),
        ),
        op ? null : h('div.range-row', h('span.muted', '攻击范围'), rangeMini(d.range)),
        d.talents.length ? h('div.talents', d.talents.map((t) => h('div', h('b', t.name), t.description))) : null,
        skill
          ? h('div.skill', h('div.t', imgEl(skillIcon(skill), '#ffd23f'), h('b', skill.name)), h('div.muted', skillMeta(skill).join(' · ')), h('p', skill.description))
          : null,
      ),
    );
    retreatBtn = skillBtn = skillLabel = null;
    skillProg = null;
    if (!op) {
      ctrl.replaceChildren();
      return;
    }
    retreatBtn = h(
      'button.ctrl-retreat',
      { title: '撤退 (R)', onclick: () => retreatSelected() },
      imgEl(UI_ICON.retreat, '#ff6b72'),
      h('small', `+${Math.floor(d.cost * RETREAT_REFUND)}`),
    );
    const children: HTMLElement[] = [retreatBtn];
    if (skill) {
      const manual = skill.trigger === 'manual' && !skill.strike;
      skillBtn = h(`button.ctrl-skill${manual ? '' : '.passive'}`, { title: manual ? '开启技能 (S)' : '自动触发技能', onclick: () => manual && useSkill() });
      skillBtn.innerHTML = `<svg viewBox="0 0 76 76"><circle cx="38" cy="38" r="34" fill="rgba(0,0,0,.6)" stroke="rgba(255,255,255,.15)" stroke-width="4"/><circle class="prog" cx="38" cy="38" r="34" fill="none" stroke="#ffd23f" stroke-width="4" stroke-dasharray="0 213.6" transform="rotate(-90 38 38)"/></svg>`;
      skillBtn.appendChild(h('div.face', imgEl(skillIcon(skill), '#ffd23f')));
      skillLabel = h('small');
      skillBtn.appendChild(skillLabel);
      skillProg = skillBtn.querySelector('circle.prog');
      children.push(skillBtn);
    }
    ctrl.replaceChildren(...children);
  }

  function updateOpPanel(): void {
    const b = session.battle;
    const sel = ctx.sel;
    const op = sel.op !== undefined ? b.operators.find((o) => o.uid === sel.op) : undefined;
    const slot = !op && sel.inspect ? b.slots.find((x) => x.def.id === sel.inspect) : undefined;
    if (!op && !slot) {
      setHidden(opInfo, true);
      setHidden(ctrl, true);
      panelKey = undefined;
      return;
    }
    setHidden(opInfo, ctx.prefs.panelsHidden);
    // While a card is being placed the panel must not swallow the drop on the tiles under it.
    setClass(opInfo, 'passive', sel.mode.kind !== 'idle');
    setHidden(ctrl, !op);
    const key = op ? `u${session.generation}:${op.uid}` : `s${slot!.def.id}`;
    if (panelKey !== key) {
      panelKey = key;
      if (op) buildOpPanel(op.def, op.skill, op);
      else buildOpPanel(slot!.def, slot!.def.skills[slot!.skillIndex]);
    }
    if (!op) {
      // Deck card: base values plus deploy status.
      const d = slot!.def;
      set(ov['v-hp'], String(d.hp));
      set(ov['v-atk'], String(d.atk));
      set(ov['v-def'], String(d.def));
      set(ov['v-res'], String(d.res));
      set(ov['v-block'], String(d.blockCount));
      set(ov['v-aspd'], `${d.attackInterval}s`);
      const reason = b.canDeployIgnoringTile(d.id);
      syncTags(opStatuses!, [
        ['', `费用 ${d.cost}`],
        ['', `再部署 ${d.redeployTime}s`],
        slot!.cooldown > 0 ? ['danger', `冷却中 ${slot!.cooldown.toFixed(1)}s`] : reason ? ['danger', reason] : ['ok', '可部署'],
      ]);
      return;
    }
    const s = op.stats;
    set(ov['v-hp'], `${Math.ceil(op.hp)}/${Math.round(op.maxHp)}`);
    set(ov['v-atk'], String(Math.round(s.get('atk'))), s.trend('atk'));
    set(ov['v-def'], String(Math.round(s.get('def'))), s.trend('def'));
    set(ov['v-res'], String(Math.round(s.get('res'))), s.trend('res'));
    set(ov['v-block'], `${op.blockUsed()}/${op.blockCapacity()}`, s.trend('blockCount'));
    set(ov['v-aspd'], `${s.attackCooldown().toFixed(2)}s`, (-s.trend('aspd') || s.trend('attackInterval')) as -1 | 0 | 1);
    syncTags(opStatuses!, statusTags(op));

    // Controls next to the operator: retreat (top-left) and skill (bottom-right). Positioned with
    // transforms (compositor only) and rounded so a still operator causes no writes at all.
    const p = renderer.operatorScreen(b.grid, op);
    if (retreatBtn) setStyle(retreatBtn, 'transform', `translate3d(${Math.round(p.x - p.size * 1.05)}px, ${Math.round(p.y - p.size * 0.75)}px, 0) translate(-50%, -50%)`);
    if (skillBtn && op.skill) {
      setStyle(skillBtn, 'transform', `translate3d(${Math.round(p.x + p.size * 1.1)}px, ${Math.round(p.y + p.size * 0.6)}px, 0) translate(-50%, -50%)`);
      const ratio = op.skillActive ? op.skillRemaining / op.skillDuration : op.sp / op.skill.spCost;
      if (skillProg) setAttr(skillProg, 'stroke-dasharray', `${(Math.min(1, ratio) * 213.6).toFixed(1)} 213.6`);
      setClass(skillBtn, 'ready', op.skillReady);
      setClass(skillBtn, 'active', op.skillActive);
      if (skillLabel) {
        setText(
          skillLabel,
          op.skillActive
            ? `${op.skillRemaining.toFixed(1)}s`
            : op.hasStatus('silence') || op.hasStatus('stun')
              ? '无法使用'
              : op.skillReady
                ? op.skill.trigger === 'manual' && !op.skill.strike
                  ? 'READY'
                  : 'AUTO'
                : `${Math.floor(op.sp)}/${op.skill.spCost}`,
        );
      }
    }
  }

  function updateEnemyPanel(): void {
    const sel = ctx.sel;
    const e = sel.enemy !== undefined ? session.battle.enemies.find((x) => x.uid === sel.enemy) : undefined;
    if (!e) {
      setHidden(enemyInfo, true);
      enemyKey = undefined;
      return;
    }
    setHidden(enemyInfo, ctx.prefs.panelsHidden);
    const key = `${session.generation}:${e.uid}:${e.phase}`;
    if (enemyKey !== key) {
      enemyKey = key;
      ev = {};
      const d = e.def;
      const phase = e.phase > 0 ? e.baseDef.phases[e.phase - 1] : undefined;
      enemyStatuses = h('div.statuses');
      enemyInfo.replaceChildren(
        h(
          'div.hero',
          imgEl(enemyIcon(d), '#fff4f0'),
          h(
            'div',
            h('div', { style: 'font-size:20px;font-weight:700' }, d.name),
            h('span.tag.danger', ENEMY_LEVEL[d.level]),
            d.motion === 'fly' ? h('span.tag.blue', '空中') : null,
            e.phaseCount > 1 ? h('span.tag', `阶段 ${e.phase + 1}/${e.phaseCount}${phase?.name ? ` · ${phase.name}` : ''}`) : null,
          ),
        ),
        h(
          'div.body',
          enemyStatuses,
          h(
            'div.kv',
            kv(STAT_ICON.hp, '生命', 'e-hp', ev),
            kv(STAT_ICON.atk, '攻击', 'e-atk', ev),
            kv(STAT_ICON.def, '防御', 'e-def', ev),
            kv(STAT_ICON.res, '法抗', 'e-res', ev),
            kv('gi:walk', '速度', 'e-spd', ev),
            kv(STAT_ICON.aspd, '间隔', 'e-int', ev),
            kv(STAT_ICON.block, '阻挡占用', 'e-bc', ev),
            kv('gi:weight', '重量', 'e-w', ev),
            kv('gi:path-distance', '剩余路程', 'e-dist', ev),
          ),
          phase?.description ? h('p', phase.description) : d.description ? h('p', d.description) : null,
          d.talents.map((t) => h('div', h('b', { style: 'color:var(--accent)' }, `${t.name} `), t.description)),
          d.immunities.length ? h('p', `免疫：${d.immunities.map((i) => IMMUNITY[i]).join('、')}`) : null,
          e.phase < e.baseDef.phases.length ? h('p.muted', `还有 ${e.baseDef.phases.length - e.phase} 个后续阶段`) : null,
        ),
      );
    }
    const s = e.stats;
    set(ev['e-hp'], `${Math.ceil(e.hp)}/${Math.round(e.maxHp)}`);
    set(ev['e-atk'], String(Math.round(s.get('atk'))), s.trend('atk'));
    set(ev['e-def'], String(Math.round(s.get('def'))), s.trend('def'));
    set(ev['e-res'], String(Math.round(s.get('res'))), s.trend('res'));
    set(ev['e-spd'], s.get('speed').toFixed(2), s.trend('speed'));
    set(ev['e-int'], `${s.attackCooldown().toFixed(2)}s`);
    set(ev['e-bc'], e.def.unblockable ? '无法阻挡' : e.def.blockCost === 0 ? '0（不占用）' : String(e.def.blockCost));
    set(ev['e-w'], String(e.def.weight));
    set(ev['e-dist'], `${e.remainingDistance().toFixed(1)} 格`);
    syncTags(enemyStatuses!, statusTags(e));
  }

  return {
    opInfo,
    enemyInfo,
    ctrl,
    hiddenChip,
    useSkill,
    retreatSelected,
    update() {
      updateOpPanel();
      updateEnemyPanel();
      const sel = ctx.sel;
      setHidden(hiddenChip, !(ctx.prefs.panelsHidden && (sel.op !== undefined || sel.enemy !== undefined || sel.inspect !== undefined)));
    },
  };
}
