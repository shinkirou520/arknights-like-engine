import { WaveSpawner } from '../core/waves';
import type { EnemyDef, LevelDef, OperatorDef, SkillDef, TalentDef } from '../data/schema';
import { EDITOR_LEVEL_ID } from '../data/source';
import { h } from '../ui/dom';
import { CLASS_ICON, CLASS_NAME, enemyIcon, imgEl, opIcon, opPortrait, RARITY_COLOR, skillIcon, STAT_ICON } from '../ui/icons';

export const CLASS_ORDER = ['vanguard', 'guard', 'defender', 'sniper', 'caster', 'medic', 'supporter', 'specialist'] as const;

export function stars(n: number): HTMLElement {
  return h(`span.stars.r${n}`, '★'.repeat(n));
}

export function diamonds(n: number, of = 3): HTMLElement {
  return h('span.diamonds', Array.from({ length: of }, (_, i) => h(`i${i < n ? '.on' : ''}`)));
}

/** Large squad / archive card. */
export function opCard(def: OperatorDef, opts: { selected?: boolean; order?: number; focus?: boolean; onClick?: () => void } = {}): HTMLElement {
  return h(
    `div.opcard.r${def.rarity}${opts.selected ? '.selected' : ''}${opts.focus ? '.focus' : ''}`,
    { style: { '--oc': def.color ?? '#777' }, onclick: opts.onClick, title: def.name },
    imgEl(opIcon(def), '#ffffff', 'art'),
    h('div.cls', imgEl(CLASS_ICON[def.class])),
    stars(def.rarity),
    opts.order ? h('div.order', String(opts.order)) : null,
    h('div.foot', h('div.name', def.name), h('div.sub', h('span', CLASS_NAME[def.class]), h('span.num', `COST ${def.cost}`))),
  );
}

/** Small deploy card for the battle deck. */
export function deckCard(def: OperatorDef): HTMLElement {
  return h(
    `div.dcard.r${def.rarity}`,
    { style: { '--oc': def.color ?? '#777', '--rc': RARITY_COLOR[def.rarity] } },
    imgEl(opIcon(def), '#ffffff', 'art'),
    h('div.cls', imgEl(CLASS_ICON[def.class])),
    h('div.cost', String(def.cost)),
    h('div.nm', def.name),
    h('div.cd', { hidden: true }),
  );
}

export function rangeMini(rows: string[]): HTMLElement {
  const w = Math.max(...rows.map((r) => r.length));
  return h(
    'div.range-mini',
    { style: { gridTemplateColumns: `repeat(${w}, 15px)` } },
    rows.flatMap((r) => [...r.padEnd(w, '.')].map((c) => h(`i${c === 'O' ? '.o' : c === 'x' || c === 'X' ? '.x' : ''}`))),
  );
}

export function skillMeta(s: SkillDef): string[] {
  const out = [{ auto: '自动回复', offensive: '攻击回复', defensive: '受击回复' }[s.spType]];
  out.push(s.strike ? '强化下次攻击' : s.trigger === 'auto' ? '自动触发' : '手动触发');
  out.push(`SP ${s.initialSp}/${s.spCost}`);
  if (s.duration > 0) out.push(`持续 ${s.duration}s`);
  else if (!s.strike) out.push('瞬发');
  return out;
}

export function skillCard(s: SkillDef, index: number, on: boolean, onClick?: () => void): HTMLElement {
  return h(
    `div.skill-card${on ? '.on' : ''}`,
    { onclick: onClick },
    h('div.ic', imgEl(skillIcon(s), '#ffd23f'), h('span.idx', `S${index + 1}`)),
    h('div', h('div.t', h('b', s.name)), h('div.meta', skillMeta(s).map((m) => h('span', m))), h('p', s.description)),
  );
}

export function talentList(talents: TalentDef[]): HTMLElement[] {
  return talents.map((t) => h('div.talent', h('b', t.name), t.description));
}

export function statGrid(def: OperatorDef): HTMLElement {
  const kv = (icon: string, k: string, v: string | number) => [h('span.k', imgEl(icon), k), h('span.v', String(v))];
  return h(
    'div.kv',
    kv(STAT_ICON.hp, '生命', def.hp),
    kv(STAT_ICON.atk, '攻击', def.atk),
    kv(STAT_ICON.def, '防御', def.def),
    kv(STAT_ICON.res, '法抗', def.res),
    kv(STAT_ICON.block, '阻挡', def.blockCount),
    kv(STAT_ICON.aspd, '攻击间隔', `${def.attackInterval}s`),
    kv(STAT_ICON.cost, '费用', def.cost),
    kv(STAT_ICON.redeploy, '再部署', `${def.redeployTime}s`),
  );
}

const ATTACK_NAME = { physical: '物理', arts: '法术', true: '真实', heal: '治疗' } as const;

/** Full operator detail (squad screen / archive). */
export function opDetail(def: OperatorDef, skillIndex: number, onSkill?: (i: number) => void): HTMLElement {
  return h(
    'div',
    h(
      `div.hero.r${def.rarity}`,
      { style: { '--oc': def.color ?? '#777' } },
      imgEl(opPortrait(def), '#ffffff', 'art'),
      h(
        'div.info',
        stars(def.rarity),
        h('div.nm', def.name),
        h('div.cls', imgEl(CLASS_ICON[def.class]), CLASS_NAME[def.class], h('span.muted', `· ${def.position === 'melee' ? '近战位' : '远程位'} · ${ATTACK_NAME[def.attackType]}${def.canHitAir ? ' · 对空' : ''}`)),
      ),
    ),
    def.description ? h('div.sec', h('div.desc', def.description)) : null,
    h('div.sec', h('h5', '属性', h('span.latin', 'ATTRIBUTES')), statGrid(def)),
    h('div.sec', h('h5', '攻击范围', h('span.latin', 'RANGE')), rangeMini(def.range)),
    def.talents.length ? h('div.sec', h('h5', '天赋', h('span.latin', 'TALENT')), talentList(def.talents)) : null,
    def.skills.length
      ? h(
          'div.sec',
          h('h5', '技能', h('span.latin', 'SKILL')),
          def.skills.map((s, i) => skillCard(s, i, i === skillIndex, onSkill ? () => onSkill(i) : undefined)),
        )
      : null,
  );
}

export function enemyChip(def: EnemyDef, count?: number): HTMLElement {
  const tip = [def.name, def.description, ...def.talents.map((t) => `【${t.name}】${t.description}`)].filter(Boolean).join('\n');
  return h(
    `div.enemy-chip.${def.level}`,
    { title: tip },
    imgEl(enemyIcon(def), '#fff4f0'),
    h('span', def.name),
    count ? h('span.n', `×${count}`) : null,
  );
}

/** Unique enemies of a level with counts, in order of first appearance. */
export function levelEnemies(level: LevelDef): { id: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const e of new WaveSpawner(level.waves).due(Infinity)) counts.set(e.enemy, (counts.get(e.enemy) ?? 0) + 1);
  return [...counts].map(([id, count]) => ({ id, count }));
}

export function levelCode(level: LevelDef): string {
  if (level.id === EDITOR_LEVEL_ID) return 'EX';
  if (level.id === 'sandbox') return 'TEST';
  return level.id.toUpperCase().slice(0, 7);
}

/** Level name without a leading "1-1 " style code. */
export function levelTitle(level: LevelDef): string {
  const n = level.name.trim();
  return n.startsWith(level.id) ? n.slice(level.id.length).trim() || n : n;
}
