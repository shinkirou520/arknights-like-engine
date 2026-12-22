import { effectInfo, effectTypes, TARGETS } from '../core/effects';
import { STAT_KEYS } from '../core/stats';
import { formatContent } from '../data/format';
import { Checkpoint, EnemyDef, EnemyPhase, LevelDef, OperatorDef, RouteDef, SkillDef, TalentDef, WaveDef } from '../data/schema';

/** Examples rendered by the real formatter, so they always follow the spec. */
export const SAMPLES = {
  operator: {
    id: 'storm-caller',
    name: '雷鸣',
    description: '链术师，法术会在敌人之间弹射。',
    class: 'caster',
    rarity: 5,
    position: 'ranged',
    icon: 'gi:lightning-helix',
    color: '#6aa8ff',
    cost: 22,
    hp: 1150,
    atk: 560,
    def: 90,
    res: 20,
    attackInterval: 2.3,
    attackType: 'arts',
    canHitAir: true,
    projectileSpeed: 14,
    range: ['xxx', 'Oxxx', 'xxx'],
    talents: [{ name: '链击', description: '攻击弹射到附近 2 名敌人，每次伤害 ×0.85', effects: [{ type: 'onHit', effects: [{ type: 'chain', bounces: 2 }] }] }],
    skills: [
      {
        name: '天罚',
        description: '对攻击范围内所有敌人造成 280% 法术伤害并眩晕 1.5 秒',
        icon: 'gi:lightning-storm',
        spCost: 45,
        initialSp: 20,
        effects: [
          { type: 'damage', atkRatio: 2.8, damageType: 'arts' },
          { type: 'applyStatus', status: 'stun', duration: 1.5, target: 'enemiesInRange' },
        ],
      },
    ],
  },
  enemy: {
    id: 'rock-golem',
    name: '岩石傀儡',
    description: '被击倒后会碎裂成更快的形态。',
    level: 'elite',
    icon: 'gi:rock-golem',
    hp: 6000,
    atk: 450,
    def: 500,
    speed: 0.5,
    blockCost: 2,
    weight: 3,
    immunities: ['root'],
    talents: [{ name: '岩肤', description: '受到的伤害 -20%', effects: [{ type: 'modifyStat', stat: 'damageTaken', mode: 'mul', value: 0.8 }] }],
    phases: [{ name: '碎岩', description: '移速提升，不再减伤', trigger: 'death', transition: 1.5, hp: 3000, speed: 1.1, talents: [] }],
  },
};
export const LEVEL_SAMPLE = {
  id: 'fork-road',
  name: '岔路',
  description: '两路敌人在中央汇合后冲向蓝门。',
  tiles: [
    '#############',
    'S....^^^^^^^#',
    '#^^^.^.....^#',
    '#^^^.......=G',
    '#^^^.^.....^#',
    'S....^^^^^^^#',
    '#############',
  ],
  lifePoints: 3,
  initialCost: 12,
  deployLimit: 7,
  routes: [
    { id: 'north', checkpoints: [{ x: 0, y: 1 }, { x: 12, y: 3 }] },
    { id: 'south', checkpoints: [{ x: 0, y: 5 }, { x: 12, y: 3 }] },
    { id: 'air', motion: 'fly', checkpoints: [{ x: 0, y: 1 }, { x: 12, y: 3 }] },
  ],
  waves: [
    { time: 8, enemy: 'soldier', route: 'north', count: 4, interval: 3 },
    { time: 15, enemy: 'soldier', route: 'south', count: 4, interval: 3 },
    { time: 35, enemy: 'drone', route: 'air', count: 2, interval: 3 },
    { time: 50, enemy: 'heavy', route: 'north' },
  ],
};
const sample = (kind: 'operator' | 'enemy') => formatContent(kind, SAMPLES[kind]);

const keys = (s: { shape: Record<string, unknown> }) => Object.keys(s.shape).map((k) => `\`${k}\``).join(' → ');

/** The data format specification (also written to data/SPEC.md by `npm run data:format`). */
export function dataSpecMarkdown(): string {
  return `
## 数据规范

所有干员、敌人、关卡都遵循同一套规范。编辑器、AI 助手和服务器保存时会自动按规范格式化；手动编辑后运行 \`npm run data:format\` 统一格式，\`npm test\` 会检查所有文件是否符合规范。

### 1. 文件与 ID

- 每个对象一个文件：\`data/operators/<id>.json\`、\`data/enemies/<id>.json\`、\`data/levels/<id>.json\`，**文件名必须等于 id**。
- id 只使用小写字母、数字和连字符，以字母或数字开头，最长 64 个字符，例如 \`storm-caller\`、\`1-4\`。
- 路线 id 在关卡内唯一，建议使用 \`main\`、\`north\`、\`air\` 这类有意义的名称。

### 2. 文件结构

- 第一个字段是 \`$schema\`，指向 \`data/schema/\` 下对应的 JSON Schema（\`../schema/operator.schema.json\` 等）。VS Code 等编辑器会据此提供自动补全、悬停说明和错误提示。
- 字段顺序固定，与下面列出的顺序一致。
- **所有非可选字段都显式写出，包括默认值**，改数值时不用猜默认值。可选字段未使用时省略，包括 \`icon\`、\`portrait\`、\`color\`、\`projectileSpeed\`，以及阶段中的覆盖项。
- 不允许出现未定义的字段；拼写错误会被当作错误报告出来，不会被悄悄忽略。
- 效果同样写出全部参数（包括默认值），参数顺序与该效果的定义一致，嵌套效果同理。

### 3. 排版

- UTF-8、LF 换行、2 空格缩进、文件末尾换行。
- 只包含简单值的数组或对象，如果一行放得下（≤ 120 列）就写在一行，例如 \`"range": ["xxx", "Oxxx", "xxx"]\`、波次、检查点、简单效果；否则每个元素占一行。
- \`tiles\` 始终每行一个字符串，便于直接看出地图形状。

### 4. 书写约定

- 名称和说明使用简体中文。关卡名称不包含关卡编号（编号就是 id，界面会自动显示）。技能 / 天赋的 \`description\` 必须与实际效果一致，写明数值与持续时间，例如「15 秒内攻击力 +50%，攻击速度 +30」。
- 单位：时间为秒，速度为格/秒，比例为小数（0.5 = 50%），法抗 0–100，距离与半径为格。
- 图标优先使用 \`gi:<game-icons 名称>\`，自定义图片上传后使用 \`/assets/<哈希>.png\`。
- 颜色使用 \`#rrggbb\`。

### 5. 字段顺序

- **干员**：${keys(OperatorDef)}
- **技能**：${keys(SkillDef)}
- **天赋**：${keys(TalentDef)}
- **敌人**：${keys(EnemyDef)}
- **敌人阶段**：${keys(EnemyPhase)}
- **关卡**：${keys(LevelDef)}
- **路线**：${keys(RouteDef)}，检查点：${keys(Checkpoint)}
- **波次**：${keys(WaveDef)}
`;
}

/**
 * The in-game manual. Written as Markdown so the same text is rendered in the UI and handed to the
 * AI assistant as reference. The effect list is generated from the live effect registry.
 */
export function manualSections(): { id: string; title: string; md: string }[] {
  const effects = effectTypes()
    .map((t) => {
      const info = effectInfo(t);
      return `- \`${t}\` — ${info?.doc ?? ''}\n  示例：\`${JSON.stringify(info?.example ?? { type: t })}\``;
    })
    .join('\n');

  return [
    {
      id: 'play',
      title: '模拟器操作',
      md: `
## 模拟器操作

- **流程**：主页选择关卡 → 编队（选干员、为每人选定一个技能）→ 进入模拟。
- **部署**：把底部的干员卡拖到绿色格子上松开，再朝攻击方向滑动后松开。也可以点击卡片（或按数字键 1–9）后点击格子。松开位置略偏时会自动吸附到最近的可部署格。近战位只能放在地面 \`.\`，远程位只能放在高台 \`^\`。
- **选择朝向**：按住干员所在格向攻击方向滑动后松开；或用方向键 / Q E 旋转，Enter 确认。点在离干员较远的位置会取消部署。
- **查看干员**：点击部署栏中的卡片即可查看属性、天赋、技能、攻击范围和能否部署；已经部署的干员点击卡片会直接选中场上单位。
- **场上操作**：点击干员后，左上方的 ✕ 是撤退（返还一半费用），右下方圆形按钮是技能。点击敌人可以查看敌人情报、当前状态、剩余路程和所处阶段，地图上会画出它剩下的路线。
- **子弹时间**：拖动部署、查看干员或敌人时，模拟降速到 0.2×。
- **星级**：没有漏怪 3 星，有漏怪但获胜 2 星。

### 时间控制

- 右上角依次是：回到开头、后退 5 秒、暂停 / 继续、单步一帧、速度（0.25× – 16×）。
- 底部时间轴显示当前时间、帧号（30 帧 / 秒）、已模拟的范围、每条指令（绿 部署 / 红 撤退 / 黄 技能 / 蓝 沙盒操作）和每一波出怪（红色刻度，金色为首领）。
- **回溯**：点击或拖动时间轴即可跳到任意已模拟的时刻。模拟是确定性的，回到过去会从头重算到那一刻，结果与原来完全一致。
- **回放与分支**：回到过去后，之后记录的指令会自动回放（时间轴显示「回放中」）；此时下达任何新指令，就会从这一刻分支，之后的旧指令被丢弃。
- 结算页的「回溯 -10s」会回到结束前 10 秒并暂停，方便逐帧查看或改变打法。

### 模拟器面板（左上角图表按钮，或按 D）

- **工具**（仅沙盒）：补满费用、清除冷却（同时充满技能 SP）、清场；选择任意敌人从指定红门（或全部红门）生成，地面敌人自动寻路到最近的蓝门，空中敌人直线飞行。
- **数据**：每名干员的伤害、DPS、治疗量和承受伤害，可随时从当前时刻重新统计。
- **指令**：按时间列出全部指令，点击跳转到该指令执行的时刻。

### 方案（导出 / 导入）

- 底部「导出」把编队和全部指令保存为方案 JSON；「导入」读取方案并从头回放。
- 方案与命令行通用：\`npm run sim -- <关卡 id> --plan <方案.json>\` 可以无头运行同一场战斗，结果完全相同。
- 方案格式：\`{ "level": 关卡 id, "squad": [{ "id", "skill" }], "steps": [{ "time", "action", … }] }\`，action 为 deploy（operator、x、y、dir）、retreat、skill（operator）、spawn（enemy、gate）、refillCost、resetCooldowns、clearEnemies。费用不足、冷却中或 SP 未满的指令会等待到可以执行为止。

### 快捷键

| 按键 | 作用 |
|---|---|
| 空格 | 暂停 / 继续 |
| F | 1× / 2× 切换 |
| - / = | 降低 / 提高速度 |
| . / Shift + . | 单步 1 帧 / 前进 1 秒（会先暂停） |
| , / Shift + , | 后退 1 帧 / 后退 5 秒 |
| Home | 回到开头（回放已记录的指令） |
| 1–9 | 选择第 N 张部署卡 |
| 方向键、Q / E、Enter | 选择朝向、旋转、确认部署 |
| S / R | 选中干员后：开技能 / 撤退 |
| D | 展开 / 收起模拟器面板 |
| Tab | 隐藏 / 显示信息面板（偏好会被记住） |
| Esc | 取消当前操作 / 打开菜单 |

- **画质**：菜单里可以选择高 / 中 / 低。低画质降低渲染分辨率并关闭环境粒子，适合低性能设备或高分辨率手机。
- **安卓应用**：系统返回键会先取消当前操作、关闭面板或返回上一页，在主页连按两次退出；切到后台时自动暂停。内容保存在应用内，卸载会一并删除，重要内容请在「快照」页导出。
- **沙盒**：左侧导航的「沙盒」是不计入主线的测试关卡：不会结束，敌人进入蓝门也不扣生命，不记录成绩。在编辑器中把关卡的「类别」设为「沙盒」，即可制作自己的测试关卡。
- **快照**：左侧导航的「快照」页面。
  - 最多保存 5 个快照，每个快照包含全部干员、敌人、关卡、它们使用的上传图片和编队配置（不包含通关记录）。
  - 一键即可全部恢复；恢复前的状态会自动存为「恢复前备份」，可以撤销。
  - 该页面还提供导入 JSON 和导出全部内容。
`,
    },
    {
      id: 'rules',
      title: '战斗规则',
      md: `
## 战斗规则

- **伤害**：物理 = max(攻击 − 防御, 攻击 × 5%)；法术 = max(攻击 × (1 − 法抗/100), 攻击 × 5%)；真实 = 攻击。之后再乘以目标的「受到伤害倍率」(damageTaken)，最后由护盾先行吸收。防御和法抗被削减到负数时按 0 计算，法抗最高按 100 计算。
- **暴击**：critRate 概率，伤害 × critDamage（默认 1.6）。**闪避** dodge 对物理和法术攻击生效，对真实伤害和技能 / 效果造成的伤害无效。**吸血** lifesteal 按实际扣除的生命回复。
- **阻挡**：地面敌人走到有阻挡能力的干员格子时，如果干员剩余阻挡数 ≥ 敌人的 **阻挡占用** (blockCost)，敌人就被阻挡；阻挡占用为 0 的敌人会被阻挡，但不占用阻挡数。标记 **unblockable** 的敌人无法被阻挡。飞行敌人不能被阻挡，只有 canHitAir 的干员能攻击它们。干员总能攻击自己阻挡的敌人。
- **推拉**：displace 的移动距离要除以敌人的 **重量** (weight)。
- **索敌**：干员优先攻击自己阻挡的敌人，其次是离蓝门最近的敌人；治疗优先治疗生命比例最低的友军。远程敌人优先攻击嘲讽 (taunt) 最高的干员，其次是最近的干员。
- **状态**：
  - **眩晕 stun**：不能移动、攻击，技能 SP 不回复，不能开技能（已开启的技能继续计时）。
  - **束缚 root**：不能移动，可以攻击。
  - **沉默 silence**：不能开技能；天赋带来的光环、周期效果、触发效果暂停（敌人的天赋能力同理）。
  - **减速**：speed 的负修正。
  - 同一状态取剩余时间较长的一个，不会叠加。敌人可以通过 immunities 免疫 stun / root / silence / slow。
- **技能 SP**：auto 每秒回复 1 点（受 spRegen 影响）；offensive 每次攻击回复 1 点；defensive 每次被攻击回复 1 点。技能持续期间不回复 SP。
- **撤退**：返还一半部署费用；撤退或阵亡后进入再部署冷却。
- **多阶段敌人**：击倒上一阶段（death 触发，生命回满）或生命低于阈值（hp 触发，保持生命比例）后进入下一阶段。转换期间敌人原地不动、无法被选中、不受伤害；进入新阶段时状态和护盾被清除，属性、外观、天赋按阶段设置替换，然后执行该阶段的进入效果。只有最后一个阶段被击倒才计入击杀。
`,
    },
    {
      id: 'operator',
      title: '干员格式',
      md: `
## 干员格式（data/operators/<id>.json）

\`\`\`json
${sample('operator')}\`\`\`

- **class**：vanguard 先锋 / guard 近卫 / defender 重装 / sniper 狙击 / caster 术师 / medic 医疗 / supporter 辅助 / specialist 特种。
- **position**：melee（地面）/ ranged（高台）。
- **attackType**：physical / arts / true / heal（heal 为治疗友军）。
- **range**：朝右时的攻击范围，\`O\` 是干员所在格，\`x\` 是覆盖格，\`.\` 为空，行长度可以不同。
- **skills**：最多 3 个。
  - duration = 0 为瞬发；strike: true 只强化下一次攻击。
  - 不带 duration 的属性修正在技能结束时移除；带 duration 的独立计时。
  - 技能期间改变攻击范围用 \`changeRange\` 效果（编辑器中勾选「技能期间改变攻击范围」即可）。
- **talents**：部署时生效，直到撤退或阵亡。
- **icon / portrait**：\`gi:<名称>\` 表示 game-icons.net 图标，也可以是 \`/assets/…\`、\`https://…\` 或 \`data:image/…\`。
- **数值参考**（4–5★）：先锋 cost 10–12、hp 1400、atk 450–520；近卫 cost 17–21、hp 2400–2800、atk 640–720；重装 cost 19、hp 3600、def 680；狙击 cost 12、atk 520、间隔 1.0；术师 cost 20–22、atk 560–620、间隔 1.6–2.3；医疗 cost 16–18、atk 300–420、间隔 2.85。
`,
    },
    {
      id: 'enemy',
      title: '敌人格式',
      md: `
## 敌人格式（data/enemies/<id>.json）

\`\`\`json
${sample('enemy')}\`\`\`

- **level**：normal / elite / boss（首领有血条和 WARNING 提示）。
- **motion**：walk / fly。
- **range**：攻击半径，0 表示只打阻挡自己的干员。
- **blockCost**：被阻挡时占用干员的阻挡数，0 表示仍会被阻挡但不占用阻挡数。
- **unblockable**：true 表示无法被阻挡，会直接穿过干员。
- **weight**：抵抗推拉的程度。
- **phases**（可选）：每个阶段可以覆盖 hp / atk / def / res / attackInterval / attackType / speed / range / stopToAttack / projectileSpeed / icon / color / immunities / talents，未写的沿用上一阶段。
  - trigger："death"（击倒后复活，回满血）或 "hp"（生命 ≤ hpBelow × 最大生命时）。
  - transition：转换时间（秒）。
  - effects：进入阶段时执行一次的效果。
- **数值参考**：士兵 hp 1650 / atk 200 / def 100 / 速度 1.0；重甲兵 hp 5000 / def 600 / 速度 0.6；无人机 hp 1500，飞行；首领 hp 30000 左右。
- 敌人天赋中的「enemies…」指干员，「allies…」指其他敌人；enemiesInRange 和 alliesInRange 用 radius（默认等于攻击半径，最少 1 格）作为范围。
`,
    },
    {
      id: 'level',
      title: '关卡与地图设计',
      md: `
## 关卡格式与地图设计（data/levels/<id>.json）

\`\`\`json
${formatContent('level', LEVEL_SAMPLE)}\`\`\`

### 字段

- **tiles**：地图，每个字符一格，所有行等长。
  - \`.\` 地面：可通行，近战可部署。
  - \`=\` 道路：可通行，不可部署。
  - \`^\` 高台：不可通行，远程可部署。
  - \`#\` 墙：不可通行，不可部署。
  - \`S\` 红门：出怪点。
  - \`G\` 蓝门：防守点。
- **category**：main 为主线关卡，出现在「作战」；sandbox 为沙盒测试关卡，出现在「沙盒」，不会结束也不扣生命。
- **routes**：路线。
  - 第一个检查点通常放在红门，**最后一个检查点必须是蓝门**。
  - 地面路线（walk）在相邻检查点之间自动按最短路径（上下左右四方向）寻路，路径只能经过 \`.\` \`=\` \`S\` \`G\`；想让敌人绕远路，就在拐点加检查点。
  - 空中路线（fly）在检查点之间直线飞行，无视地形。
  - 检查点的 wait 表示到达后停留的秒数。
- **waves**：波次。从第 time 秒开始，每隔 interval 秒出一个，共 count 个。enemy 为敌人 id，route 为路线 id。
- **roster**：可用干员 id 列表，空数组表示全部可用。squadSize 为编队人数上限，deployLimit 为同时部署上限。

### 设计准则

- **尺寸**：宽 9–16、高 5–9，四周用 \`#\` 围起来；红门放在地图边缘，蓝门放在另一侧。
- **部署位**：
  - 每条地面路线上至少要有 4 个 \`.\` 格子给近战阻挡；路线两侧 1–2 格内至少要有 6 个 \`^\` 高台给远程。
  - 不希望玩家放人的通道用 \`=\`。
- **路线**：
  - 多条路线最好在蓝门前汇合，形成防守要点；也可以让它们分开，考验玩家的分兵。
  - 有空中敌人时，要保证高台能覆盖它们的直线航线。
- **波次**：
  - 第一波在 5–10 秒后出现，让玩家有时间部署先锋。
  - 普通关卡 15–35 个敌人，精英放在中后段，首领最后出场。
  - 同一时间不要从所有红门同时涌出大量敌人。
- **数值**：
  - 普通关卡：生命 3，初始费用 10–15，费用每秒 1，部署上限 6–8，编队 12。
  - 首领关：生命可以设为 5。
  - 敌人进入蓝门扣除 lifeDamage（首领通常是 3）。
- **难度参考**：
  - **简单**：单路线，士兵 / 猎犬为主，15 个左右。
  - **中等**：两条路线加少量空中单位，加入术士、重甲兵、盾卫，20–30 个。
  - **困难**：三条路线或长迂回路径，加入自爆虫、刺客、萨满、首领，30 个以上。
- **校验**：保存前会检查每条地面路线能否走通、终点是不是蓝门、敌人和路线 id 是否存在、地图行长是否一致，不合格的关卡不会被保存。
`,
    },
    { id: 'spec', title: '数据规范', md: dataSpecMarkdown() },
    {
      id: 'effects',
      title: '效果参考',
      md: `
## 效果参考

技能 effects、天赋 effects 和阶段 effects 都是效果数组，每个效果写作 \`{ "type": …, 参数… }\`。

**目标 target**：${TARGETS.join(' / ')}。「allies / enemies」相对施放者的阵营；target 指当前目标（命中 / 被击杀的单位、攻击者、强化攻击的目标）；*NearTarget 以 target（没有 target 时以施放者自身）为中心，半径为 radius。

**属性 stat**：${STAT_KEYS.join(' / ')}。修正方式 mode：add 加算 / pct 百分比 / mul 乘算，最终值 = (基础 + Σadd) × (1 + Σpct) × Πmul。aspd 基础 100；hits 为每次攻击的段数；damageTaken 基础 1。

${effects}

**嵌套**：onHit / onKill / onHurt / onDeath / periodic 的 effects 里可以继续放任何效果（最多嵌套 4 层）。技能 / 效果造成的伤害不会触发 onHit，避免无限循环。
`,
    },
    {
      id: 'editor',
      title: '编辑器与 AI 助手',
      md: `
## 编辑器与 AI 助手

- **关卡**：
  - 绘制地块、放置路线检查点（地面路线自动寻路）。
  - 编辑波次、设置可用干员。
  - 可以试玩，或保存到关卡库。
- **干员 / 敌人**：
  - 表单编辑全部属性，右侧实时预览。
  - 在「多阶段」中勾选启用后，可以给敌人添加阶段。
  - 保存前会完整校验，错误会显示在右侧。
- **快照**：编辑器右上角「快照」打开快照页面。大批量修改（包括让 AI 修改）之前，建议先创建一个快照。
- **AI 助手**（编辑器右下角）：
  - 用自然语言描述需求，AI 会读取、创建和修改干员与敌人，也能**创建新地图**（地形、路线、波次）。
  - 关卡只能新建，或继续修改本次对话中它自己建的关卡，**不会修改已有关卡**。新建的关卡旁有「在编辑器打开」和「试玩」按钮。
  - 保存关卡后，AI 会收到一份布局报告（路线长度、可部署位置数量、敌人总数），据此自查难度。
  - 每次保存都会经过和编辑器相同的校验，校验失败时 AI 会看到错误并自行修正；已保存的修改可以一键撤销。
  - 支持三种协议：OpenAI Chat Completions（含所有兼容服务）、Anthropic Messages、Gemini generateContent，在设置中填写 Base URL、API Key 和模型。
  - 服务器模式下请求经本地服务器转发；浏览器模式下由浏览器直接请求，服务商需要允许跨域访问。
  - API Key 只保存在本机浏览器中。
`,
    },
  ];
}

/** Full manual as one Markdown string (AI reference). */
export function manualMarkdown(): string {
  return manualSections()
    .map((s) => s.md.trim())
    .join('\n\n');
}
