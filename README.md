# 方舟战斗模拟器

类明日方舟的格子塔防战斗模拟器（TypeScript + Canvas）。确定性的战斗内核（30 帧/秒，同样的编队和指令必然得到同样的结果），配上可以暂停、单步、变速、拖动时间轴回溯、记录与回放指令的模拟器界面。另有 2.5D 战场、干员天赋和多技能、效果系统、多阶段首领、网页编辑器（关卡 / 干员 / 敌人）、内置 AI 助手和说明书，以及一个轻量的 Node 后端。

```bash
npm install
npm run dev        # 开发：后端 + Vite 热更新，同一端口 http://127.0.0.1:5173
npm start          # 生产：构建后由后端提供服务（gzip + 缓存）
npm run dev:static # 只启动前端（浏览器模式，不需要后端）
npm test           # 引擎、机制、状态与伤害审计、数据校验、存储层、AI 协议、4 个关卡的脚本化通关、模拟会话（录制 → 回放 → 回溯一致性）
npm run sim -- 1-4 --plan scripts/plans/1-4.json   # 命令行无头跑关卡（也可以用模拟器导出的方案）
npm run bench      # 无头模拟性能基准（各关卡 + 满编沙盒压力场景，ticks/s）
npm run android:build   # 构建网页并打包安卓 APK（见「安卓应用」）
npm run data:format   # 按数据规范格式化 data/，并重新生成 schema 与 SPEC.md
npm run data:check    # 只检查，不修改
```

环境变量：`PORT`（默认 5173）、`HOST`（默认 127.0.0.1）、`DATA_DIR`（默认 `./data`）、`ALLOW_REMOTE_AI`（设为 1 时允许非本机客户端使用 AI 转发）。

游戏内的「说明书」页面（主页左侧导航，或编辑器右上角）包含完整的操作说明、战斗规则、数据格式、关卡与地图设计规范和效果参考；AI 助手也使用这份说明书作为参考资料。

## 两种运行模式

| | 服务器模式（`npm run dev` / `npm start`） | 浏览器模式（静态托管 / `dev:static`） |
|---|---|---|
| 内容保存 | 写入 `data/<类型>/<id>.json`，保存前会校验 | 浏览器 localStorage |
| 上传图片 | `data/assets/`，按内容哈希去重 | 缩放后以 data URL 内嵌 |
| 图标 | 后端提供 game-icons | 随网页打包：用到的约 100 个内联，全集（`game-icons.json`）按需加载。两种模式都不需要外网 |
| 通关记录 | `data/records.json` | localStorage |

前端启动时请求 `/api/health`，据此自动选择模式。

## 模拟器

- **流程**：在关卡图上选择关卡，查看敌方情报和地图预览，然后进入编队（每关人数上限不同，每名干员选定一个技能 S1–S3，编队按关卡记忆），再进入模拟。
- **部署**：把卡片拖到绿色格子上松开，再朝攻击方向滑动后松开；也可以点击卡片或按 `1`–`9` 后点击格子。松开的位置略偏时会吸附到最近的可部署格。部署、选择期间进入 0.2× 子弹时间。触屏拖动部署同样可用。
- **查看与操作**：点击部署栏的卡片查看属性、天赋、技能、攻击范围和能否部署；点击场上干员显示信息面板（眩晕、沉默、护盾、增减益等状态）、撤退按钮（✕，返还一半费用）和技能按钮（圆环表示 SP 进度）。点击敌人查看情报、状态、剩余路程和阶段，地图上会画出它剩下的路线。
- **时间控制**（右上角）：回到开头、后退 5 秒、暂停 / 继续、单步一帧、速度 0.25×–16×。
- **时间轴**（底部）：显示当前时间与帧号、已模拟的范围、每条指令和每一波出怪。点击或拖动即可回溯到任意时刻——内核是确定性的，回溯就是从头重算到那一刻，结果与原来逐帧一致。回溯后，之后记录的指令自动回放；此时下达新指令就从这一刻分支，旧的后续指令被丢弃。
- **模拟器面板**（左上角，`D`）：「工具」（仅沙盒：补满费用、清除冷却、清场、从指定红门生成任意敌人）、「数据」（每名干员的伤害、DPS、治疗、承伤）、「指令」（全部指令，点击跳转）。
- **方案**：底部「导出」把编队和全部指令保存为方案 JSON，「导入」从头回放。方案和 `npm run sim -- <关卡> --plan <方案.json>` 通用，命令行跑出的结果与界面中完全相同。
- **快捷键**：`空格` 暂停，`F` 1×/2×，`-` / `=` 调速，`.` / `Shift+.` 单步 1 帧 / 1 秒，`,` / `Shift+,` 后退 1 帧 / 5 秒，`Home` 回到开头，`1`–`9` 选卡，方向键 / `Q` `E` + `Enter` 选择朝向，`S` 开技能，`R` 撤退，`D` 模拟器面板，`Tab` 隐藏 / 显示信息面板，`Esc` 取消 / 菜单。
- **画质**：菜单中可选高 / 中 / 低（限制渲染分辨率），低性能设备或高分辨率手机建议用中或低。
- **结算**：3 星 = 无漏怪。结算页有每名干员的伤害、治疗和承伤统计，并可「回溯 -10s」或导出方案。
- **沙盒**：左侧导航的「沙盒」是不计入主线的测试关卡（关卡的 `category` 为 `sandbox`）：不会结束，敌人进入蓝门不扣生命，也不记录成绩。沙盒工具的操作同样记录在时间轴上，可以回溯和导出。
- **快照**：左侧导航的「快照」页面。
  - 最多保存 5 个快照，每个快照包含全部干员、敌人、关卡、它们使用的上传图片和编队配置（通关记录不包含在内）。
  - 一键全部恢复；恢复前的状态自动存为「恢复前备份」，不占快照位，可以撤销。
  - 该页面同时提供导入 JSON 和导出全部内容。服务器模式下快照存放在 `data/snapshots/`。

### 方案格式

```json
{
  "level": "1-1",
  "squad": [{ "id": "vanguard", "skill": 0 }, { "id": "guard", "skill": 1 }],
  "steps": [
    { "time": 0, "action": "deploy", "operator": "vanguard", "x": 1, "y": 2, "dir": "right" },
    { "time": 12.5, "action": "skill", "operator": "guard" },
    { "time": 30, "action": "retreat", "operator": "vanguard" },
    { "time": 31, "action": "spawn", "enemy": "soldier", "gate": { "x": 0, "y": 2 } }
  ]
}
```

`action` 还有 `refillCost`、`resetCooldowns`、`clearEnemies`。费用不足、再部署冷却中或 SP 未满的指令会等到可以执行时再执行（并挡住后面的指令）。只写 `steps` 数组也可以。

### 性能

- 内核：效果参数只解析一次（按对象缓存，不再每次命中 / 光环脉冲都跑 zod）、属性值用定长数组缓存、每帧循环不分配临时数组、单目标选择用线性扫描。`npm run bench` 中各关卡约 48–69 万 tick/s，满编沙盒压力场景约 6 万 tick/s（优化前约 25–49 万 / 2.6 万），所以回溯一场 3 分钟的战斗只需十几毫秒。
- 渲染：背景和地形缓存为一张静态图；光晕、发光、受击闪白和伤害数字都是缓存精灵（不再每帧创建渐变或使用 shadowBlur）；精灵按屏幕像素绘制；粒子有上限、火花批量绘制；暂停且没有操作时不重绘。地形的噪点、接触阴影、门的光照全部烘焙在静态图里，单位的部署、攻击、受击、行走、阵亡动画只改变贴图的位置和缩放。
- 布局：地图按有效区域（去掉外圈墙）适配屏幕，外圈延伸到 HUD 之下；手机横屏、竖屏和桌面各有布局。
- 界面：HUD 只在数值变化时写 DOM、用 transform 代替宽度 / 位置动画、布局只在尺寸变化时计算（ResizeObserver），去掉画布上方的 backdrop-filter。满编沙盒场景（14 名干员、约 40 个敌人）主线程耗时约降低三分之一，暂停时降低约 80%。

## 安卓应用

`android/` 是一个很薄的原生壳（Java，无第三方依赖，APK 约 3 MB）：全屏横屏 WebView，网页全部打包在 APK 里，离线可用。

```bash
export ANDROID_HOME=/path/to/android-sdk   # 需要 platforms;android-36、build-tools;35.0.0，以及 JDK 17+
npm run android:build
# → android/app/build/outputs/apk/release/app-release.apk
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

- **系统要求**：Android 8.0（API 26）以上；系统 WebView 111 以上，过旧时启动会提示更新。
- **壳做的事**：系统返回键（先关面板 / 返回上一页，主页连按两次退出）、导出时弹出系统保存对话框、导入时选择文件、触感反馈、作战时保持亮屏、切到后台自动暂停、避开刘海与挖孔。网页侧接口在 `src/platform/`，原生侧在 `ShellBridge.java`。
- **数据**：干员、关卡、编队、记录和快照保存在应用内部，卸载即删除；重要内容请在「快照」页导出。不参与系统云备份（其中可能有 AI 服务的 API Key）。
- **权限**：只有网络，仅 AI 助手使用。
- **版本号**：取自 `package.json`。
- **签名**：默认用仓库里公开的测试密钥 `android/test.keystore`，只适合自己安装。要发布请创建 `android/keystore.properties`（已被 git 忽略），写入自己的 `storeFile`、`storePassword`、`keyAlias`、`keyPassword`。更换签名后需要先卸载旧版本才能安装。

## 编辑器（editor.html）

- **关卡**：
  - 画地块，调整地图尺寸。
  - 添加路线检查点，实时预览 A* 路径；走不通的段会标红。
  - 编辑波次表，查看出怪时间轴。
  - 设置可用干员、编队人数等参数。
  - 可以试玩、保存到关卡库，或导出 JSON。
- **干员 / 敌人**：
  - 表单编辑全部属性。
  - 技能可以勾选「技能期间改变攻击范围」，然后直接绘制技能期间的范围。
  - 敌人有「阻挡占用」设置；勾选启用后可以配置多阶段（见下文）。
  - 图标选择器：搜索 4000+ game-icons，也可以上传图片或填写图片链接。
  - 点格子绘制攻击范围。
  - 编辑天赋和技能 JSON，下拉菜单可以插入各种效果的模板。
  - 实时校验，右侧实时预览卡片、令牌和详情。

## AI 助手

编辑器右上角的「AI 助手」可以用自然语言创建和修改干员与敌人，并设计新地图：

- **权限**：可以读取、创建和修改干员和敌人；关卡只能新建，不能修改或覆盖已有关卡（本次对话中它自己新建的关卡可以继续修改）。能用的工具只有 `list_content`、`get_content`、`save_content`，kind 接受 operator / enemy / level。
- **新地图**：保存关卡后会返回一份布局报告（地图尺寸、各路线长度、路线旁的近战位和高台数量、敌人数量和最后出怪时间），方便模型自查难度。聊天记录里的关卡条目可以「在编辑器打开」继续手动调整，或直接「试玩」。设计规范见说明书的「关卡与地图设计」一节。
- **校验**：每次保存都会经过和编辑器相同的完整校验，失败时把错误返回给模型让它修正。每次成功保存都可以一键撤销。
- **协议**：
  - **OpenAI Chat Completions**：OpenAI 官方，以及所有兼容 `/chat/completions` 的服务。
  - **Anthropic Messages**：通过官方 SDK `@anthropic-ai/sdk` 调用，默认模型 `claude-opus-5`。使用官方地址时会默认开启服务端拒答回退（`fallbacks: "default"`）。
  - **Gemini generateContent**。
- **转发**：服务器模式下，请求经 `/api/ai/turn` 由本地后端转发，没有跨域问题；这个接口默认只接受本机请求。浏览器模式下由浏览器直接请求服务商，服务商需要支持跨域。
- **API Key**：只保存在本机浏览器中（勾选「记住」时存到 localStorage，否则只存在当前标签页的 sessionStorage），不会写入 `data/`。

## 内容格式与数据规范

所有内容都是 JSON，完整规范见 **[data/SPEC.md](data/SPEC.md)**（由代码生成，也收录在游戏的「说明书」中）。要点：

- **文件与 ID**：每个对象一个文件，`data/operators|enemies|levels/<id>.json`，文件名等于 id。id 只用小写字母、数字和连字符。
- **`$schema`**：每个文件第一个字段是 `$schema`，指向 `data/schema/*.schema.json`。VS Code 等编辑器会提供自动补全、悬停说明和错误提示；效果参数也有完整的类型提示。
- **字段写法**：字段顺序固定；非可选字段一律显式写出（包括默认值）；不允许出现未定义的字段，拼写错误会直接报错。
- **排版**：2 空格缩进；短的纯值数组 / 对象写在一行（≤ 120 列）；`tiles` 每行一个字符串。
- **统一格式化**：编辑器、AI 助手和服务器保存时都会自动按规范格式化。手动编辑后运行 `npm run data:format` 即可统一格式、修正文件名，并重新生成 schema 和 SPEC.md；`npm run data:check` 或 `npm test` 会检查是否符合规范。
- **导入**：也可以导入单个文件，或导入 `{ "operators": [], "enemies": [], "levels": [] }` 形式的合集。

### 图标 `icon` / `portrait`

- `"gi:<名称>"`：game-icons.net 的图标，编辑器里可以搜索。
- `"/assets/<哈希>.png"`：上传到服务器的图片。
- `"https://…"` 或 `"data:image/…"`：任意图片。

未设置时使用职业（或敌人）的默认图标。本项目**不附带**任何官方美术资源；如需使用其他图片，请自行确认授权。

### 干员

示例见 `data/operators/*.json`，字段含义见 JSON Schema 中的说明。

- `range`：朝右时的攻击范围，`O` 为自身所在格，`x` 为覆盖格，`.` 为空格。部署时按朝向旋转；被自己阻挡的敌人始终在范围内。
- `skills`：最多 3 个，编队时选择其一。
  - `spType`：`auto` 每秒 +1 SP / `offensive` 每次攻击 +1 / `defensive` 每次受击 +1。
  - `trigger`：`auto`（SP 满且有目标时自动开启）或 `manual`（手动）。
  - `duration`：0 表示瞬发。
  - `strike: true`：只强化下一次攻击，比如「强力击」。
  - 技能期间改变攻击范围使用 `changeRange` 效果。
- `talents`：部署时生效，一直持续到撤退或阵亡。

### 敌人

在基础属性之外，敌人还有这些字段：

- `level`：normal / elite / boss。
- `motion`：walk / fly。
- `blockCost`：被阻挡时占用干员的阻挡数；0 表示仍会被阻挡，但不占用阻挡数。
- `unblockable`：true 表示无法被阻挡，会直接穿过干员。
- `weight`：抵抗推拉，被推动的距离要除以它。
- `range`：攻击半径，0 表示只打阻挡自己的干员。
- `immunities`：stun / root / silence / slow。
- `talents`：出场时生效，写法和干员相同，「敌方」指干员。

**多阶段 `phases`**（可选）：按顺序进入的后续阶段。

- 触发方式：`trigger: "death"` 表示上一阶段被击倒后复活并回满生命；`trigger: "hp"` 表示生命 ≤ `hpBelow` × 最大生命时转换，保持生命比例。
- 可覆盖字段：hp / atk / def / res / attackInterval / attackType / speed / range / stopToAttack / projectileSpeed / icon / color / immunities / talents，未写的沿用上一阶段。
- `transition`：转换时间（秒），期间敌人原地不动、无法被选中、不受伤害。
- 进入新阶段时清除状态和护盾，然后执行一次 `effects`。
- 只有最后一个阶段被击倒才计入击杀。内置首领「破碎者」就是两阶段的示例。

### 关卡

`tiles` 中每个字符代表一格：`.` 地面（近战可部署）、`=` 道路、`^` 高台（远程可部署）、`#` 墙、`S` 红门、`G` 蓝门。其他字段：`routes`（检查点列表，地面路线自动用 A* 寻路，路线最后一点必须是蓝门）、`waves`（出怪时间、敌人、路线、数量、间隔）、`lifePoints`、`initialCost`、`costRegen`、`maxCost`、`deployLimit`、`squadSize`、`roster`（为空表示所有干员可用）。

## 战斗规则摘要

- **伤害公式**：物理 `max(攻击 − 防御, 5% 攻击)`；法术 `max(攻击 × (1 − 法抗/100), 5% 攻击)`；真实 = 攻击。之后乘以目标的 `damageTaken`，最后由护盾先行吸收。防御 / 法抗被削减到负数时按 0 计算。
- **闪避**：对物理和法术攻击生效，对真实伤害和技能效果造成的伤害无效。
- **状态**：
  - 眩晕：不能移动、攻击，不回 SP，不能开技能。
  - 束缚：不能移动，可以攻击。
  - 沉默：不能开技能；天赋带来的光环、周期效果、触发效果暂停，敌人同理。
  - 同一状态取剩余时间较长的一个，不会叠加。
- **撤退**：返还 50% 费用；撤退或阵亡后进入再部署冷却。

这些规则在 `tests/audit.test.ts` 中逐项按精确数值校验，覆盖干员与敌人双方。

## 效果系统

技能、天赋和敌人天赋都由效果列表组成：`{ "type": "...", ...参数 }`。

**目标 `target`**（「友方 / 敌方」相对施放者阵营）：`self`、`target`（被命中者、攻击者、被击杀者等，取决于触发方式）、`alliesInRange`、`enemiesInRange`、`allAllies`、`allEnemies`、`enemiesNearTarget`、`alliesNearTarget`（后两个配合 `radius`）。敌人没有格子范围，它的 `*InRange` 使用 `radius`（默认取其攻击半径）。

| 效果 | 说明 |
|---|---|
| `modifyStat` | 修改属性。不填 `duration` 时持续到技能结束；同一来源的同一属性会刷新而不是叠加 |
| `aura` | 光环，持续作用于范围内的单位 |
| `damage` | `amount` + 攻击力 × `atkRatio`；`excludeTarget` 可用来做溅射 |
| `heal` / `shield` | 治疗 / 护盾（固定值、攻击力倍率、最大生命倍率三者相加） |
| `applyStatus` | `stun` 眩晕、`root` 束缚、`silence` 沉默，可设置 `chance` 概率 |
| `chain` | 从主目标开始弹射到附近敌人，每跳伤害乘以 `falloff` |
| `displace` | 沿敌人的行进路线推回（`back`）或拉近（`forward`），距离除以敌人重量 |
| `gainCost` / `gainSp` | 获得部署费用 / 回复 SP |
| `changeRange` / `setAttackType` | 技能期间更换攻击范围 / 攻击类型 |
| `onHit` / `onKill` / `onHurt` / `onDeath` | 触发器：命中、击杀、受击、死亡时执行嵌套的 `effects` |
| `periodic` | 每隔 `interval` 秒执行一次嵌套的 `effects` |

**可修改的属性 `stat`**：`maxHp`、`atk`、`def`、`res`、`aspd`（基础 100）、`attackInterval`、`speed`、`blockCount`、`targetCount`、`spRegen`、`hpRegen`、`hits`（每次攻击的段数）、`dodge`（闪避率）、`lifesteal`（吸血比例）、`taunt`（嘲讽等级）、`damageTaken`（受到伤害倍率）、`critRate`（暴击率）、`critDamage`（暴击倍率）。叠加规则：`(基础 + Σadd) × (1 + Σpct) × Πmul`。

在代码中注册新的效果类型：

```ts
import { registerEffect } from './src/core/effects';
registerEffect('setHp', { schema: z.object({ type: z.literal('setHp'), hp: z.number() }), apply(ctx, p) { ctx.caster.hp = p.hp; } });
```

## 后端 API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 检测后端是否可用 |
| GET | `/api/content` | 返回全部内容，支持 ETag / 304 |
| PUT / DELETE | `/api/content/:kind/:id` | 保存（先完整校验）/ 删除 |
| GET / POST | `/api/assets` | 列出 / 上传图片（最大 8MB，按文件内容识别类型，按哈希命名） |
| GET | `/assets/:name` | 读取上传的图片（带沙箱 CSP） |
| GET | `/api/icons/search?q=` | 搜索 game-icons 图标 |
| GET | `/api/icons/game-icons/:name.svg?color=` | 着色后的图标 SVG |
| GET / POST | `/api/records[/:levelId]` | 读取 / 写入通关记录 |
| GET / POST | `/api/snapshots` | 列出 / 创建快照（最多 5 个；`replaceOldest: true` 时替换最早的一个） |
| POST | `/api/snapshots/:id/restore` | 恢复快照（当前状态自动存为恢复前备份） |
| POST | `/api/snapshots/undo` | 撤销上次恢复 |
| PATCH / DELETE | `/api/snapshots/:id` | 重命名 / 删除快照 |
| POST | `/api/ai/turn` | 把 AI 助手的一轮请求转发给配置的服务商（默认只允许本机） |

默认只监听 127.0.0.1。

## 目录

| 路径 | 内容 |
|---|---|
| `src/core/` | 确定性战斗模拟（30 tick/s，不依赖 DOM）：单位、战斗、效果、技能、寻路、方案（指令脚本） |
| `src/sim/` | 模拟会话：固定步长时钟（变速、暂停、单步）、指令时间轴、确定性回溯、方案导入导出、伤害统计（不依赖 DOM，有单元测试） |
| `src/data/` | schema、内容加载与校验、服务器 / 浏览器数据源 |
| `src/render/` | 2.5D 投影、地形材质与光影（一次性绘制）、单位精灵缓存、单位动画与特效 |
| `src/game/` | 界面：主页 / 关卡图、编队、干员档案；`screens/battle/` 是模拟器界面（HUD、信息面板、输入、模拟器面板、时间轴、结算）；`styles/` 是按页面拆分的样式 |
| `src/platform/` | 浏览器与安卓应用的差异：保存文件、触感、返回键 |
| `android/` | 安卓应用工程 |
| `build/` | Vite 插件（图标打包） |
| `src/editor/` | 关卡、干员、敌人编辑器，图标选择器 |
| `src/ai/` | AI 助手：三种协议的适配层、工具循环、聊天面板 |
| `src/manual/` | 说明书（Markdown，同时供游戏页面和 AI 使用） |
| `src/ui/` | 主题样式、DOM 工具、图标系统 |
| `server/` | 零依赖 Node HTTP 服务：内容存储、快照、图标、AI 转发（开发模式下内嵌 Vite） |
| `data/` | 干员（14）、敌人（11）、关卡（4 个主线 + 沙盒）；`schema/` 是生成的 JSON Schema，`SPEC.md` 是数据规范；上传的图片和通关记录也存放在这里 |

## 致谢

- 图标：[game-icons.net](https://game-icons.net)，作者 Lorc、Delapouite 等，许可证 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)。
- 字体：Barlow Condensed（SIL OFL），通过 @fontsource 引入。
