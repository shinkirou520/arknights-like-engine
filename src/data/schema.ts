import { z } from 'zod';

/**
 * Content schemas. These are the single source of truth for the data format:
 * - field order here is the canonical order written to disk (see ./format.ts),
 * - descriptions end up in the generated JSON Schemas (data/schema/*.schema.json),
 * - objects are strict, so misspelled keys are reported instead of silently ignored.
 */

/**
 * Tile legend used by level `tiles` rows.
 *   .  ground   — walkable, melee operators deployable
 *   =  road     — walkable, not deployable
 *   ^  highland — not walkable, ranged operators deployable
 *   #  wall     — not walkable, not deployable
 *   S  spawn    — walkable (red box)
 *   G  goal     — walkable (blue box)
 */
export const TILE_CHARS = ['.', '=', '^', '#', 'S', 'G'] as const;
export type TileChar = (typeof TILE_CHARS)[number];

const positive = z.number().positive();
const nonNeg = z.number().min(0);
const nonNegInt = z.number().int().min(0);

/** Lowercase letters, digits and hyphens; also the file name (`<id>.json`). */
export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const ContentId = z
  .string()
  .regex(ID_PATTERN, 'id 只能使用小写字母、数字和连字符，并以字母或数字开头（最多 64 个字符）')
  .describe('唯一 ID，同时也是文件名：小写字母、数字、连字符');

/** Optional `$schema` pointer so editors can autocomplete and validate the file. */
const SchemaRef = z.string().optional().describe('JSON Schema 路径，供编辑器自动补全与校验');

export const DamageType = z.enum(['physical', 'arts', 'true']);
export type DamageType = z.infer<typeof DamageType>;

export const AttackType = z.enum(['physical', 'arts', 'true', 'heal']);
export type AttackType = z.infer<typeof AttackType>;

export const Direction = z.enum(['right', 'down', 'left', 'up']);
export type Direction = z.infer<typeof Direction>;

export const STATUSES = ['stun', 'root', 'silence'] as const;
export const Status = z.enum(STATUSES);
export type Status = z.infer<typeof Status>;

/**
 * Image reference: `gi:<name>` for a game-icons.net icon (https://game-icons.net, CC BY 3.0),
 * or any image URL (`/assets/…` uploaded to the local server, `https://…`, `data:image/…`).
 */
export const IconRef = z
  .string()
  .min(1)
  .max(200_000)
  .describe('图标：gi:<game-icons 名称>，或 /assets/…、https://…、data:image/… 图片');

/** Attack range drawn facing right; `O` marks the operator's own tile, `x` marks covered tiles, anything else is empty. */
export const RangeShape = z
  .array(z.string().regex(/^[.xO]*$/, '范围只能包含 . x O 三种字符'))
  .min(1)
  .refine((rows) => rows.join('').split('').filter((c) => c === 'O').length === 1, {
    message: 'range must contain exactly one "O" marking the operator tile',
  })
  .describe('朝右时的攻击范围：O = 自身所在格，x = 覆盖格，. = 空格');

/** Effect params are validated by each effect's own schema in the effect registry. */
export const EffectSpec = z.looseObject({ type: z.string() }).describe('效果：{ "type": 效果类型, ...参数 }，见说明书「效果参考」');
export type EffectSpec = z.infer<typeof EffectSpec>;
const Effects = z.array(EffectSpec).default([]);

/** Passive ability, applied once when the unit enters the field. */
export const TalentDef = z.strictObject({
  name: z.string().min(1).describe('天赋名称'),
  description: z.string().default('').describe('天赋说明（须与实际效果一致）'),
  effects: Effects.describe('部署 / 出场时施加的效果'),
});
export type TalentDef = z.infer<typeof TalentDef>;

export const SkillDef = z.strictObject({
  name: z.string().min(1).describe('技能名称'),
  description: z.string().default('').describe('技能说明（须与实际效果一致，写明数值和持续时间）'),
  icon: IconRef.optional(),
  spType: z.enum(['auto', 'offensive', 'defensive']).default('auto').describe('SP 回复：auto 每秒 +1 / offensive 每次攻击 +1 / defensive 每次受击 +1'),
  trigger: z.enum(['auto', 'manual']).default('manual').describe('触发：auto 自动（SP 满且有目标）/ manual 手动'),
  spCost: positive.describe('SP 消耗'),
  initialSp: nonNeg.default(0).describe('部署时的初始 SP'),
  duration: nonNeg.default(0).describe('持续时间（秒），0 = 瞬发'),
  strike: z.boolean().default(false).describe('true = 只强化下一次攻击，效果仅作用于这一击'),
  effects: Effects.describe('技能效果'),
});
export type SkillDef = z.infer<typeof SkillDef>;

export const OperatorClass = z.enum(['vanguard', 'guard', 'defender', 'sniper', 'caster', 'medic', 'supporter', 'specialist']);
export type OperatorClass = z.infer<typeof OperatorClass>;

export const OperatorDef = z.strictObject({
  $schema: SchemaRef,
  id: ContentId,
  name: z.string().min(1).describe('名称'),
  description: z.string().default('').describe('简介'),
  class: OperatorClass.describe('职业'),
  rarity: z.number().int().min(1).max(6).default(3).describe('星级 1–6'),
  position: z.enum(['melee', 'ranged']).describe('部署位置：melee 地面 / ranged 高台'),
  icon: IconRef.optional().describe('头像图标；省略时使用职业图标'),
  portrait: IconRef.optional().describe('立绘；省略时使用头像图标'),
  color: z.string().optional().describe('主题色 #rrggbb'),
  cost: nonNegInt.describe('部署费用'),
  redeployTime: nonNeg.default(70).describe('再部署时间（秒）'),
  blockCount: nonNegInt.default(0).describe('阻挡数'),
  hp: positive.describe('生命上限'),
  atk: nonNeg.describe('攻击力'),
  def: nonNeg.default(0).describe('防御力'),
  res: z.number().min(0).max(100).default(0).describe('法术抗性 0–100'),
  attackInterval: positive.describe('攻击间隔（秒）'),
  attackType: AttackType.default('physical').describe('攻击类型：physical / arts / true / heal（治疗）'),
  targetCount: z.number().int().min(1).default(1).describe('同时攻击的目标数'),
  canHitAir: z.boolean().default(false).describe('能否攻击空中单位'),
  projectileSpeed: positive.optional().describe('弹道速度（格/秒）；省略 = 瞬间命中'),
  range: RangeShape,
  talents: z.array(TalentDef).default([]).describe('天赋'),
  skills: z.array(SkillDef).max(3).default([]).describe('技能（最多 3 个，编队时选择其一）'),
});
export type OperatorDef = z.infer<typeof OperatorDef>;

const Immunity = z.enum([...STATUSES, 'slow']);

/**
 * An extra phase of a multi-phase enemy. Phases are entered in order: when the previous phase is
 * defeated (`death`, HP refills) or when HP falls to `hpBelow` of max (`hp`). Every override left out
 * keeps the previous phase's value; `talents` replaces the previous talents when given.
 */
export const EnemyPhase = z.strictObject({
  name: z.string().default('').describe('阶段名称'),
  description: z.string().default('').describe('阶段说明'),
  trigger: z.enum(['death', 'hp']).default('death').describe('进入条件：death 上一阶段被击倒后复活（回满血）/ hp 生命低于阈值'),
  hpBelow: z.number().min(0).max(1).default(0.5).describe('trigger 为 hp 时的生命比例阈值'),
  transition: nonNeg.default(2).describe('转换时间（秒），期间无法被选中、不受伤害、原地不动'),
  icon: IconRef.optional(),
  color: z.string().optional().describe('主题色 #rrggbb'),
  hp: positive.optional().describe('新的生命上限'),
  atk: nonNeg.optional(),
  def: nonNeg.optional(),
  res: z.number().min(0).max(100).optional(),
  attackInterval: positive.optional(),
  attackType: DamageType.optional(),
  range: nonNeg.optional(),
  projectileSpeed: positive.optional(),
  stopToAttack: z.boolean().optional(),
  speed: nonNeg.optional(),
  immunities: z.array(Immunity).optional().describe('替换免疫列表'),
  talents: z.array(TalentDef).optional().describe('替换天赋；省略则沿用上一阶段'),
  effects: Effects.describe('进入阶段时执行一次的效果'),
});
export type EnemyPhase = z.infer<typeof EnemyPhase>;

export const EnemyDef = z.strictObject({
  $schema: SchemaRef,
  id: ContentId,
  name: z.string().min(1).describe('名称'),
  description: z.string().default('').describe('简介'),
  level: z.enum(['normal', 'elite', 'boss']).default('normal').describe('级别：normal / elite / boss'),
  motion: z.enum(['walk', 'fly']).default('walk').describe('移动方式：walk 地面 / fly 空中'),
  icon: IconRef.optional(),
  color: z.string().optional().describe('主题色 #rrggbb'),
  hp: positive.describe('生命上限'),
  atk: nonNeg.describe('攻击力；0 = 不攻击'),
  def: nonNeg.default(0).describe('防御力'),
  res: z.number().min(0).max(100).default(0).describe('法术抗性 0–100'),
  attackInterval: positive.default(1.5).describe('攻击间隔（秒）'),
  attackType: DamageType.default('physical').describe('攻击类型：physical / arts / true'),
  range: nonNeg.default(0).describe('攻击半径（格）；0 = 只攻击阻挡自己的干员'),
  projectileSpeed: positive.optional().describe('弹道速度（格/秒）；省略 = 瞬间命中'),
  stopToAttack: z.boolean().default(false).describe('有目标时停下攻击'),
  speed: nonNeg.describe('移动速度（格/秒）'),
  blockCost: nonNegInt.max(10).default(1).describe('被阻挡时占用干员的阻挡数；0 = 不占用'),
  unblockable: z.boolean().default(false).describe('无法被阻挡'),
  weight: z.number().int().min(1).default(1).describe('重量：被推拉的距离 ÷ 重量'),
  lifeDamage: z.number().int().min(1).default(1).describe('进入蓝门扣除的生命'),
  radius: z.number().positive().max(0.5).default(0.25).describe('体型半径（格）'),
  immunities: z.array(Immunity).default([]).describe('免疫：stun / root / silence / slow'),
  talents: z.array(TalentDef).default([]).describe('天赋（出场时生效）'),
  phases: z.array(EnemyPhase).max(8).default([]).describe('后续阶段（可选，最多 8 个）'),
});
export type EnemyDef = z.infer<typeof EnemyDef>;

export const Checkpoint = z.strictObject({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  wait: nonNeg.default(0).describe('到达后停留（秒）'),
});
export type Checkpoint = z.infer<typeof Checkpoint>;

export const RouteDef = z.strictObject({
  id: z.string().min(1).describe('路线 ID（关卡内唯一）'),
  motion: z.enum(['walk', 'fly']).default('walk').describe('walk = 检查点之间自动寻路；fly = 直线'),
  checkpoints: z.array(Checkpoint).min(2).describe('检查点；最后一个必须是蓝门'),
});
export type RouteDef = z.infer<typeof RouteDef>;

export const WaveDef = z.strictObject({
  time: nonNeg.describe('开始时间（秒）'),
  enemy: z.string().describe('敌人 ID'),
  route: z.string().describe('路线 ID'),
  count: z.number().int().min(1).default(1).describe('数量'),
  interval: nonNeg.default(1).describe('出怪间隔（秒）'),
});
export type WaveDef = z.infer<typeof WaveDef>;

export const LevelDef = z
  .strictObject({
    $schema: SchemaRef,
    id: ContentId,
    name: z.string().min(1).describe('名称'),
    description: z.string().default('').describe('简介'),
    category: z
      .enum(['main', 'sandbox'])
      .default('main')
      .describe('main = 主线关卡；sandbox = 沙盒测试关卡（不计入主线，不会结束，不扣生命，提供测试工具）'),
    tiles: z.array(z.string()).min(1).describe('地图：每个字符一格。. 地面 = 道路 ^ 高台 # 墙 S 红门 G 蓝门'),
    lifePoints: z.number().int().min(1).default(3).describe('生命值'),
    initialCost: nonNeg.default(10).describe('初始费用'),
    costRegen: nonNeg.default(1).describe('每秒回复费用'),
    maxCost: positive.default(99).describe('费用上限'),
    deployLimit: z.number().int().min(1).default(8).describe('同时部署上限'),
    squadSize: z.number().int().min(1).max(16).default(12).describe('编队人数上限'),
    roster: z.array(z.string()).default([]).describe('可用干员 ID；空 = 全部'),
    seed: z.number().int().default(1).describe('随机种子'),
    routes: z.array(RouteDef).min(1).describe('路线'),
    waves: z.array(WaveDef).min(1).describe('波次'),
  })
  .superRefine((lvl, ctx) => {
    const width = lvl.tiles[0].length;
    lvl.tiles.forEach((row, y) => {
      if (row.length !== width) {
        ctx.addIssue({ code: 'custom', path: ['tiles', y], message: `row length ${row.length} ≠ ${width}` });
      }
      [...row].forEach((c, x) => {
        if (!(TILE_CHARS as readonly string[]).includes(c)) {
          ctx.addIssue({ code: 'custom', path: ['tiles', y], message: `unknown tile "${c}" at x=${x}` });
        }
      });
    });
  });
export type LevelDef = z.infer<typeof LevelDef>;
/** Level as written in JSON (defaults not yet applied). */
export type LevelInput = z.input<typeof LevelDef>;

/** A bundle file may carry any mix of content. */
export const ContentPack = z.object({
  operators: z.array(z.unknown()).default([]),
  enemies: z.array(z.unknown()).default([]),
  levels: z.array(z.unknown()).default([]),
});

export function formatZodError(err: z.ZodError, prefix = ''): string[] {
  return err.issues.map((i) => {
    const path = i.path.length ? i.path.join('.') : '(root)';
    return `${prefix}${path}: ${i.message}`;
  });
}
