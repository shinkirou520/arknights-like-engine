import { z } from 'zod';
import { AttackType, DamageType, EffectSpec, formatZodError, RangeShape, Status } from '../data/schema';
import type { Battle } from './battle';
import { parseRange } from './range';
import { STAT_KEYS } from './stats';
import type { HookTrigger, Unit } from './units';

export interface EffectContext {
  battle: Battle;
  /** Unit the effect comes from; "allies" / "enemies" are relative to its side. */
  caster: Unit;
  /** Primary target: the unit hit (onHit), the attacker (onHurt), the victim (onKill), a strike's target. */
  target?: Unit;
  /** Modifier source tag; removing it undoes everything this activation applied. */
  source: string;
  /** Nesting depth of hook-triggered effects, to stop runaway chains. */
  depth: number;
}

export interface EffectHandler<P> {
  schema: z.ZodType<P>;
  /** Short Chinese description for the editor's effect palette. */
  doc?: string;
  /** Example JSON inserted by the editor. */
  example?: Record<string, unknown>;
  apply(ctx: EffectContext, params: P): void;
}

const MAX_DEPTH = 4;
const registry = new Map<string, EffectHandler<unknown>>();

/** Register a new effect type usable in skill / talent JSON as `{ "type": name, ...params }`. */
export function registerEffect<P>(type: string, handler: EffectHandler<P>): void {
  registry.set(type, handler as EffectHandler<unknown>);
}

export function effectTypes(): string[] {
  return [...registry.keys()];
}

/** Parameter schemas of every registered effect (for JSON Schema generation and canonical formatting). */
export function effectSchema(type: string): z.ZodType | undefined {
  return registry.get(type)?.schema;
}

export function effectInfo(type: string): { doc?: string; example?: Record<string, unknown> } | undefined {
  const h = registry.get(type);
  return h && { doc: h.doc, example: h.example };
}

/** Returns human-readable problems with an effect spec, including nested `effects` (empty = valid). */
export function validateEffect(spec: EffectSpec, prefix = ''): string[] {
  const h = registry.get(spec.type);
  if (!h) return [`${prefix}type: unknown effect "${spec.type}" (known: ${effectTypes().join(', ')})`];
  const r = h.schema.safeParse(spec);
  if (!r.success) return formatZodError(r.error, prefix);
  const nested = (spec as { effects?: unknown }).effects;
  if (!Array.isArray(nested)) return [];
  return nested.flatMap((n, i) => {
    const parsed = EffectSpec.safeParse(n);
    return parsed.success
      ? validateEffect(parsed.data, `${prefix}effects.${i}.`)
      : formatZodError(parsed.error, `${prefix}effects.${i}.`);
  });
}

export function applyEffects(ctx: EffectContext, specs: EffectSpec[]): void {
  if (ctx.depth > MAX_DEPTH) return;
  const cache = ctx.battle.effectCache;
  for (const spec of specs) {
    // Validating + defaulting through zod is by far the most expensive part of an effect, and
    // the same spec objects fire over and over (hooks, auras, periodic timers): parse once.
    let entry = cache.get(spec);
    if (!entry) {
      const h = registry.get(spec.type);
      if (!h) throw new Error(`unknown effect type "${spec.type}"`);
      entry = { apply: h.apply as (ctx: unknown, params: unknown) => void, params: h.schema.parse(spec) };
      cache.set(spec, entry);
    }
    entry.apply(ctx, entry.params);
  }
}

// ---------------------------------------------------------------------------
// Targeting
// ---------------------------------------------------------------------------

export const TARGETS = [
  'self',
  'target',
  'alliesInRange',
  'enemiesInRange',
  'allAllies',
  'allEnemies',
  'enemiesNearTarget',
  'alliesNearTarget',
] as const;
const Target = z.enum(TARGETS);
type Target = z.infer<typeof Target>;

const targetFields = {
  target: Target,
  /** Tiles; used by *NearTarget and by enemy casters' *InRange. */
  radius: z.number().positive().optional(),
};

const targetable = (u: Unit) => u.alive && !(u.side === 'enemy' && u.untargetable);

function allies(ctx: EffectContext): Unit[] {
  const list: Unit[] = ctx.caster.side === 'operator' ? ctx.battle.operators : ctx.battle.enemies;
  return list.filter(targetable);
}

function foes(ctx: EffectContext): Unit[] {
  const list: Unit[] = ctx.caster.side === 'operator' ? ctx.battle.enemies : ctx.battle.operators;
  return list.filter((u) => targetable(u) && canAffect(ctx.caster, u));
}

/** Operators without `canHitAir` cannot touch flying enemies. */
function canAffect(caster: Unit, u: Unit): boolean {
  return !(caster.side === 'operator' && u.side === 'enemy' && u.flying && !caster.def.canHitAir);
}

function within(center: { px: number; py: number }, radius: number) {
  return (u: Unit) => Math.hypot(u.px - center.px, u.py - center.py) <= radius + 1e-9;
}

export function resolveTargets(ctx: EffectContext, who: Target, radius?: number): Unit[] {
  const { caster } = ctx;
  const reach = radius ?? (caster.side === 'enemy' ? Math.max(1, caster.def.range) : 1);
  switch (who) {
    case 'self':
      return caster.alive ? [caster] : [];
    case 'target':
      return ctx.target && targetable(ctx.target) ? [ctx.target] : [];
    case 'allAllies':
      return allies(ctx);
    case 'allEnemies':
      return foes(ctx);
    case 'alliesInRange':
      return caster.side === 'operator'
        ? allies(ctx).filter((u) => caster.inRange(Math.floor(u.px), Math.floor(u.py)))
        : allies(ctx).filter(within(caster, reach));
    case 'enemiesInRange':
      return caster.side === 'operator' ? ctx.battle.enemiesInRange(caster) : foes(ctx).filter(within(caster, reach));
    case 'enemiesNearTarget':
      return foes(ctx).filter(within(ctx.target ?? caster, radius ?? 1));
    case 'alliesNearTarget':
      return allies(ctx).filter(within(ctx.target ?? caster, radius ?? 1));
  }
}

function casterAtk(ctx: EffectContext): number {
  return ctx.caster.stats.get('atk');
}

function casterDamageType(caster: Unit): DamageType {
  if (caster.side === 'enemy') return caster.def.attackType;
  const t = caster.attackType;
  return t === 'heal' ? 'arts' : t;
}

// ---------------------------------------------------------------------------
// Built-in effects
// ---------------------------------------------------------------------------

registerEffect('modifyStat', {
  doc: '修改属性。无 duration 时持续到技能结束；同来源同属性会刷新而非叠加。',
  example: { type: 'modifyStat', stat: 'atk', mode: 'pct', value: 0.5, target: 'self' },
  schema: z.strictObject({
    type: z.literal('modifyStat'),
    stat: z.enum(STAT_KEYS),
    mode: z.enum(['add', 'pct', 'mul']).default('pct'),
    value: z.number(),
    ...targetFields,
    target: Target.default('self'),
    /** Seconds; omitted = lasts until the skill ends (or just this attack for strikes). */
    duration: z.number().positive().optional(),
  }),
  apply(ctx, p) {
    const lowers = p.mode === 'mul' ? p.value < 1 : p.value < 0;
    // Timed buffs get their own source so ending the skill does not cut them short.
    const source = p.duration ? `${ctx.source}:timed` : ctx.source;
    for (const u of resolveTargets(ctx, p.target, p.radius)) {
      if (p.stat === 'speed' && lowers && u.side === 'enemy' && u.immune('slow')) continue;
      const hpRatio = u.hp / u.maxHp;
      u.stats.add({ stat: p.stat, mode: p.mode, value: p.value, source, remaining: p.duration ?? Infinity });
      // Raising max HP keeps the current HP ratio, like in the original game.
      if (p.stat === 'maxHp') u.hp = hpRatio * u.maxHp;
    }
    ctx.battle.refreshBlocks();
  },
});

registerEffect('aura', {
  doc: '光环：持续给范围内单位施加属性修正（离开范围后很快失效）。',
  example: { type: 'aura', stat: 'atk', mode: 'pct', value: 0.15, target: 'alliesInRange' },
  schema: z.strictObject({
    type: z.literal('aura'),
    stat: z.enum(STAT_KEYS),
    mode: z.enum(['add', 'pct', 'mul']).default('pct'),
    value: z.number(),
    ...targetFields,
    target: Target.default('alliesInRange'),
  }),
  apply(ctx, p) {
    const pulse = { type: 'modifyStat', stat: p.stat, mode: p.mode, value: p.value, target: p.target, radius: p.radius, duration: 0.35 };
    // Re-applied every 0.25s with a 0.35s duration; same-source refresh keeps it from stacking,
    // and it lapses shortly after a unit leaves the area or the activation ends.
    ctx.caster.timers.push({ source: ctx.source, interval: 0.25, acc: 0.25, effects: [pulse], remaining: Infinity });
  },
});

registerEffect('heal', {
  doc: '治疗：amount + 施放者攻击力×atkRatio + 目标最大生命×maxHpRatio。',
  example: { type: 'heal', target: 'alliesInRange', atkRatio: 0.5 },
  schema: z.strictObject({
    type: z.literal('heal'),
    ...targetFields,
    target: Target.default('self'),
    atkRatio: z.number().min(0).default(0),
    maxHpRatio: z.number().min(0).default(0),
    amount: z.number().min(0).default(0),
  }),
  apply(ctx, p) {
    const atk = casterAtk(ctx);
    for (const u of resolveTargets(ctx, p.target, p.radius)) {
      ctx.battle.heal(u, p.amount + atk * p.atkRatio + u.maxHp * p.maxHpRatio, true, ctx.caster);
    }
  },
});

registerEffect('damage', {
  doc: '造成伤害：amount + 施放者攻击力×atkRatio，按目标防御/法抗结算。',
  example: { type: 'damage', atkRatio: 2, damageType: 'arts', target: 'enemiesInRange' },
  schema: z.strictObject({
    type: z.literal('damage'),
    atkRatio: z.number().min(0).default(1),
    amount: z.number().min(0).default(0),
    damageType: DamageType.optional(),
    ...targetFields,
    target: Target.default('enemiesInRange'),
    /** Skip the primary target (for splash that should not double-hit it). */
    excludeTarget: z.boolean().default(false),
  }),
  apply(ctx, p) {
    const kind = p.damageType ?? casterDamageType(ctx.caster);
    const atk = casterAtk(ctx) * p.atkRatio + p.amount;
    for (const t of resolveTargets(ctx, p.target, p.radius)) {
      if (p.excludeTarget && t === ctx.target) continue;
      ctx.battle.dealDamage(ctx.caster, t, atk, kind, { depth: ctx.depth });
    }
  },
});

registerEffect('chain', {
  doc: '弹射：从主目标开始跳向附近未命中的敌人，每跳伤害乘以 falloff。',
  example: { type: 'chain', bounces: 3, falloff: 0.85, radius: 1.8 },
  schema: z.strictObject({
    type: z.literal('chain'),
    bounces: z.number().int().min(1).max(20),
    atkRatio: z.number().min(0).default(1),
    falloff: z.number().min(0).max(1).default(0.85),
    radius: z.number().positive().default(1.8),
    damageType: DamageType.optional(),
  }),
  apply(ctx, p) {
    if (!ctx.target) return;
    const kind = p.damageType ?? casterDamageType(ctx.caster);
    const hit = new Set<Unit>([ctx.target]);
    let from: Unit = ctx.target;
    let ratio = p.atkRatio;
    for (let i = 0; i < p.bounces; i++) {
      let next: Unit | undefined;
      let best = Infinity;
      for (const u of foes(ctx)) {
        if (hit.has(u)) continue;
        const d = Math.hypot(u.px - from.px, u.py - from.py);
        if (d <= p.radius && d < best) {
          best = d;
          next = u;
        }
      }
      if (!next) break;
      ratio *= p.falloff;
      ctx.battle.emit({ type: 'chain', fromX: from.px, fromY: from.py, toX: next.px, toY: next.py, kind });
      ctx.battle.dealDamage(ctx.caster, next, casterAtk(ctx) * ratio, kind, { depth: ctx.depth });
      hit.add(next);
      from = next;
    }
  },
});

registerEffect('applyStatus', {
  doc: '施加状态：stun 眩晕（不能行动）/ root 束缚（不能移动）/ silence 沉默（不能开技能）。',
  example: { type: 'applyStatus', status: 'stun', duration: 1.5, target: 'target' },
  schema: z.strictObject({
    type: z.literal('applyStatus'),
    status: Status,
    duration: z.number().positive(),
    chance: z.number().min(0).max(1).default(1),
    ...targetFields,
    target: Target.default('target'),
  }),
  apply(ctx, p) {
    for (const u of resolveTargets(ctx, p.target, p.radius)) {
      if (u.side === 'enemy' && u.immune(p.status)) continue;
      if (p.chance < 1 && ctx.battle.rng.next() >= p.chance) continue;
      u.statuses.set(p.status, Math.max(u.statuses.get(p.status) ?? 0, p.duration));
      ctx.battle.emit({ type: 'status', uid: u.uid, status: p.status, x: u.px, y: u.py });
    }
  },
});

registerEffect('shield', {
  doc: '护盾：吸收伤害。amount + 攻击力×atkRatio + 目标最大生命×maxHpRatio。',
  example: { type: 'shield', target: 'self', maxHpRatio: 0.3, duration: 10 },
  schema: z.strictObject({
    type: z.literal('shield'),
    ...targetFields,
    target: Target.default('self'),
    amount: z.number().min(0).default(0),
    atkRatio: z.number().min(0).default(0),
    maxHpRatio: z.number().min(0).default(0),
    /** Seconds; omitted = until the skill ends (talents: forever). */
    duration: z.number().positive().optional(),
  }),
  apply(ctx, p) {
    const atk = casterAtk(ctx);
    const source = p.duration ? `${ctx.source}:timed` : ctx.source;
    for (const u of resolveTargets(ctx, p.target, p.radius)) {
      const amount = p.amount + atk * p.atkRatio + u.maxHp * p.maxHpRatio;
      u.shields = u.shields.filter((s) => s.source !== source);
      u.shields.push({ source, amount, max: amount, remaining: p.duration ?? Infinity });
      ctx.battle.emit({ type: 'shield', uid: u.uid, amount, x: u.px, y: u.py });
    }
  },
});

registerEffect('gainCost', {
  doc: '获得部署费用。',
  example: { type: 'gainCost', amount: 10 },
  schema: z.strictObject({ type: z.literal('gainCost'), amount: z.number() }),
  apply(ctx, p) {
    ctx.battle.addCost(p.amount, ctx.caster);
  },
});

registerEffect('gainSp', {
  doc: '为干员回复技能 SP（技能持续中无效）。',
  example: { type: 'gainSp', amount: 5, target: 'alliesInRange' },
  schema: z.strictObject({
    type: z.literal('gainSp'),
    amount: z.number(),
    ...targetFields,
    target: Target.default('self'),
  }),
  apply(ctx, p) {
    for (const u of resolveTargets(ctx, p.target, p.radius)) {
      if (u.side !== 'operator' || !u.skill || u.skillActive) continue;
      u.sp = Math.max(0, Math.min(u.skill.spCost, u.sp + p.amount));
    }
  },
});

registerEffect('changeRange', {
  doc: '技能期间替换攻击范围（仅干员）。',
  example: { type: 'changeRange', range: ['xxxx', 'Oxxxx', 'xxxx'] },
  schema: z.strictObject({ type: z.literal('changeRange'), range: RangeShape }),
  apply(ctx, p) {
    if (ctx.caster.side !== 'operator') return;
    ctx.caster.overrides.push({ source: ctx.source, range: parseRange(p.range) });
    ctx.caster.recomputeRange();
  },
});

registerEffect('setAttackType', {
  doc: '技能期间改变攻击类型，例如物理 → 法术 / 真实伤害（仅干员）。',
  example: { type: 'setAttackType', attackType: 'arts' },
  schema: z.strictObject({ type: z.literal('setAttackType'), attackType: AttackType }),
  apply(ctx, p) {
    if (ctx.caster.side !== 'operator') return;
    ctx.caster.overrides.push({ source: ctx.source, attackType: p.attackType });
  },
});

registerEffect('displace', {
  doc: '推开 / 拉近敌人：沿其行进路线移动 distance 格（除以敌人重量），并解除阻挡。',
  example: { type: 'displace', distance: 1.5, direction: 'back', target: 'enemiesInRange' },
  schema: z.strictObject({
    type: z.literal('displace'),
    distance: z.number().positive(),
    direction: z.enum(['back', 'forward']).default('back'),
    ...targetFields,
    target: Target.default('target'),
  }),
  apply(ctx, p) {
    for (const u of resolveTargets(ctx, p.target, p.radius)) {
      if (u.side !== 'enemy') continue;
      const d = p.distance / u.def.weight;
      const fromX = u.x;
      const fromY = u.y;
      ctx.battle.unblock(u);
      if (p.direction === 'back') u.pushBack(d);
      else u.pullForward(d);
      u.prevX = u.x;
      u.prevY = u.y;
      ctx.battle.emit({ type: 'displace', uid: u.uid, fromX, fromY, toX: u.x, toY: u.y });
    }
  },
});

const HookSchema = (trigger: HookTrigger) =>
  z.strictObject({
    type: z.literal(`on${trigger[0].toUpperCase()}${trigger.slice(1)}`),
    chance: z.number().min(0).max(1).default(1),
    ...targetFields,
    target: Target.default('self'),
    duration: z.number().positive().optional(),
    effects: z.array(EffectSpec).min(1),
  });

const HOOK_DOCS: Record<HookTrigger, [string, Record<string, unknown>]> = {
  hit: [
    '命中时触发：每次攻击命中目标后执行 effects（其中 target 指被命中的单位）。',
    { type: 'onHit', effects: [{ type: 'damage', atkRatio: 0.5, target: 'enemiesNearTarget', radius: 1, excludeTarget: true }] },
  ],
  kill: ['击杀时触发（target 指被击杀的单位）。', { type: 'onKill', effects: [{ type: 'gainCost', amount: 1 }] }],
  hurt: [
    '受到攻击时触发（target 指攻击者），可做反伤。',
    { type: 'onHurt', effects: [{ type: 'damage', atkRatio: 0.3, target: 'target', damageType: 'true' }] },
  ],
  death: [
    '死亡时触发（以自身为中心）。',
    { type: 'onDeath', effects: [{ type: 'damage', amount: 600, target: 'enemiesNearTarget', radius: 1.3 }] },
  ],
};

for (const trigger of ['hit', 'kill', 'hurt', 'death'] as const) {
  const [doc, example] = HOOK_DOCS[trigger];
  registerEffect(`on${trigger[0].toUpperCase()}${trigger.slice(1)}`, {
    doc,
    example,
    schema: HookSchema(trigger),
    apply(ctx, p) {
      const source = p.duration ? `${ctx.source}:timed` : ctx.source;
      for (const u of resolveTargets(ctx, p.target, p.radius)) {
        u.hooks.push({ source, trigger, effects: p.effects, chance: p.chance, remaining: p.duration ?? Infinity });
      }
    },
  });
}

registerEffect('periodic', {
  doc: '周期效果：每 interval 秒执行一次 effects（持续到技能结束或 duration 秒）。',
  example: { type: 'periodic', interval: 1, effects: [{ type: 'heal', target: 'alliesInRange', atkRatio: 0.2 }] },
  schema: z.strictObject({
    type: z.literal('periodic'),
    interval: z.number().min(0.1),
    duration: z.number().positive().optional(),
    /** Fire once right away. */
    immediate: z.boolean().default(false),
    effects: z.array(EffectSpec).min(1),
  }),
  apply(ctx, p) {
    ctx.caster.timers.push({
      source: p.duration ? `${ctx.source}:timed` : ctx.source,
      interval: p.interval,
      acc: p.immediate ? p.interval : 0,
      effects: p.effects,
      remaining: p.duration ?? Infinity,
    });
  },
});
