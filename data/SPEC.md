<!-- 由 npm run data:format 根据代码生成，请勿手动修改。 -->
## 数据规范

所有干员、敌人、关卡都遵循同一套规范。编辑器、AI 助手和服务器保存时会自动按规范格式化；手动编辑后运行 `npm run data:format` 统一格式，`npm test` 会检查所有文件是否符合规范。

### 1. 文件与 ID

- 每个对象一个文件：`data/operators/<id>.json`、`data/enemies/<id>.json`、`data/levels/<id>.json`，**文件名必须等于 id**。
- id 只使用小写字母、数字和连字符，以字母或数字开头，最长 64 个字符，例如 `storm-caller`、`1-4`。
- 路线 id 在关卡内唯一，建议使用 `main`、`north`、`air` 这类有意义的名称。

### 2. 文件结构

- 第一个字段是 `$schema`，指向 `data/schema/` 下对应的 JSON Schema（`../schema/operator.schema.json` 等）。VS Code 等编辑器会据此提供自动补全、悬停说明和错误提示。
- 字段顺序固定，与下面列出的顺序一致。
- **所有非可选字段都显式写出，包括默认值**，改数值时不用猜默认值。可选字段未使用时省略，包括 `icon`、`portrait`、`color`、`projectileSpeed`，以及阶段中的覆盖项。
- 不允许出现未定义的字段；拼写错误会被当作错误报告出来，不会被悄悄忽略。
- 效果同样写出全部参数（包括默认值），参数顺序与该效果的定义一致，嵌套效果同理。

### 3. 排版

- UTF-8、LF 换行、2 空格缩进、文件末尾换行。
- 只包含简单值的数组或对象，如果一行放得下（≤ 120 列）就写在一行，例如 `"range": ["xxx", "Oxxx", "xxx"]`、波次、检查点、简单效果；否则每个元素占一行。
- `tiles` 始终每行一个字符串，便于直接看出地图形状。

### 4. 书写约定

- 名称和说明使用简体中文。关卡名称不包含关卡编号（编号就是 id，界面会自动显示）。技能 / 天赋的 `description` 必须与实际效果一致，写明数值与持续时间，例如「15 秒内攻击力 +50%，攻击速度 +30」。
- 单位：时间为秒，速度为格/秒，比例为小数（0.5 = 50%），法抗 0–100，距离与半径为格。
- 图标优先使用 `gi:<game-icons 名称>`，自定义图片上传后使用 `/assets/<哈希>.png`。
- 颜色使用 `#rrggbb`。

### 5. 字段顺序

- **干员**：`$schema` → `id` → `name` → `description` → `class` → `rarity` → `position` → `icon` → `portrait` → `color` → `cost` → `redeployTime` → `blockCount` → `hp` → `atk` → `def` → `res` → `attackInterval` → `attackType` → `targetCount` → `canHitAir` → `projectileSpeed` → `range` → `talents` → `skills`
- **技能**：`name` → `description` → `icon` → `spType` → `trigger` → `spCost` → `initialSp` → `duration` → `strike` → `effects`
- **天赋**：`name` → `description` → `effects`
- **敌人**：`$schema` → `id` → `name` → `description` → `level` → `motion` → `icon` → `color` → `hp` → `atk` → `def` → `res` → `attackInterval` → `attackType` → `range` → `projectileSpeed` → `stopToAttack` → `speed` → `blockCost` → `unblockable` → `weight` → `lifeDamage` → `radius` → `immunities` → `talents` → `phases`
- **敌人阶段**：`name` → `description` → `trigger` → `hpBelow` → `transition` → `icon` → `color` → `hp` → `atk` → `def` → `res` → `attackInterval` → `attackType` → `range` → `projectileSpeed` → `stopToAttack` → `speed` → `immunities` → `talents` → `effects`
- **关卡**：`$schema` → `id` → `name` → `description` → `category` → `tiles` → `lifePoints` → `initialCost` → `costRegen` → `maxCost` → `deployLimit` → `squadSize` → `roster` → `seed` → `routes` → `waves`
- **路线**：`id` → `motion` → `checkpoints`，检查点：`x` → `y` → `wait`
- **波次**：`time` → `enemy` → `route` → `count` → `interval`
