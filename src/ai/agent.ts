import { Grid } from '../core/grid';
import { buildRoutePath, pathLength } from '../core/pathfinding';
import { WaveSpawner } from '../core/waves';
import { loadContent, type Content, type RawEntry } from '../data/registry';
import { ID_PATTERN, type LevelDef } from '../data/schema';
import type { DataSource } from '../data/source';
import { manualMarkdown } from '../manual/manual';
import type { AiConfig, ChatMessage, Part, ToolSpec, TurnRequest, TurnResult } from './protocols';

/**
 * What the assistant may touch: operators and enemies freely; levels only by creating new ones
 * (and revising the ones it created in this conversation) — existing maps are never overwritten.
 */
export type EditableKind = 'operator' | 'enemy' | 'level';
const KINDS: EditableKind[] = ['operator', 'enemy', 'level'];
const KIND_NAME: Record<EditableKind, string> = { operator: '干员', enemy: '敌人', level: '关卡' };
const MAX_STEPS = 12;

export interface AgentHost {
  source: DataSource;
  content(): Content;
  entries(): RawEntry[];
  reload(): Promise<void>;
  /** The unit currently open in the editor, given to the model as context. */
  focus(): { kind: 'operator' | 'enemy'; id: string } | undefined;
}

export type AgentEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string; summary: string; ok: boolean; detail?: string; undo?: () => Promise<void>; level?: string }
  | { type: 'notice'; text: string };

export type Transport = (req: TurnRequest, signal?: AbortSignal) => Promise<TurnResult>;

const KIND_PARAM = { type: 'string', enum: KINDS, description: 'operator = 干员，enemy = 敌人，level = 关卡（地图）' };

export const TOOLS: ToolSpec[] = [
  {
    name: 'list_content',
    description: '列出所有干员、敌人或关卡的概要（id、名称、关键数值）。',
    parameters: { type: 'object', properties: { kind: KIND_PARAM }, required: ['kind'] },
  },
  {
    name: 'get_content',
    description: '读取一个干员、敌人或关卡的完整 JSON。修改已有内容前必须先读取；设计新关卡时可以读取已有关卡作参考。',
    parameters: {
      type: 'object',
      properties: { kind: KIND_PARAM, id: { type: 'string', description: '内容 id' } },
      required: ['kind', 'id'],
    },
  },
  {
    name: 'save_content',
    description:
      '保存一个干员、敌人或关卡。json 必须是完整对象（不是补丁），id 决定保存目标。干员和敌人可以新建或修改；关卡只能新建，或修改本次对话中你自己新建的关卡，不能覆盖已有关卡。保存前会完整校验（包括路线能否走通），失败时返回错误，请修正后重试；关卡保存成功后会返回布局报告。',
    parameters: {
      type: 'object',
      properties: { kind: KIND_PARAM, json: { type: 'string', description: '完整的 JSON 文本' } },
      required: ['kind', 'json'],
    },
  },
];

export function systemPrompt(): string {
  return `你是「方舟」编辑器内置的 AI 助手，帮助用户设计、创建和修改塔防游戏中的干员 (operator)、敌人 (enemy)，以及创建新地图（关卡，level）。

规则：
- 你只能通过工具读取和保存内容。干员和敌人可以新建或修改。
- 关卡只能新建，或修改本次对话中你自己新建的关卡，不能修改或覆盖已有关卡；如果用户要求修改已有关卡，请说明限制，建议你另建一个新关卡，或者让用户在关卡编辑器中手动修改。
- 设计关卡时遵循说明书「关卡格式与地图设计」一节：先 list_content 了解可用的敌人和干员，按用户需求画地图、设路线、排波次；保存后阅读返回的布局报告，检查路线长度、可部署位置和难度是否合理，必要时修改后重新保存。
- 修改已有内容前先用 get_content 读取完整 JSON，在其基础上修改，然后用 save_content 提交完整对象。
- 新建内容前先用 list_content 查看已有 id，避免覆盖别人的内容；id 使用小写英文、数字和连字符。
- save_content 返回校验错误时，根据错误信息修正后重试，不要编造成功。
- 数值平衡参考说明书中的数值；技能描述 (description) 要与实际效果一致。
- 严格遵守说明书中的「数据规范」：只使用定义过的字段（拼写错误会被拒绝），id 只用小写字母、数字和连字符。保存时系统会自动补全默认值、排好字段顺序并格式化，你只需保证内容正确。
- 图标使用 gi:<game-icons 名称>（例如 gi:broadsword、gi:fire-spell-cast），不确定名称时可以不设置，会使用默认图标。
- 回复使用简体中文，简要说明做了哪些修改以及设计思路。

以下是游戏说明书，其中包含完整的数据格式和效果参考：

<manual>
${manualMarkdown()}
</manual>`;
}

function rawData(host: AgentHost, kind: EditableKind, id: string): unknown {
  // The last entry wins, matching how content is loaded.
  const hits = host.entries().filter((e) => e.kind === kind && (e.data as { id?: unknown })?.id === id);
  return hits.at(-1)?.data;
}

/** Plain-text layout check returned after saving a level, so the model can judge its own map. */
export function levelReport(level: LevelDef): string {
  const grid = new Grid(level.tiles);
  const lines = [`地图 ${grid.width}×${grid.height}，类别 ${level.category === 'sandbox' ? '沙盒' : '主线'}，生命 ${level.lifePoints}，初始费用 ${level.initialCost}，部署上限 ${level.deployLimit}`];
  const onPath = new Set<string>();
  for (const r of level.routes) {
    const res = buildRoutePath(grid, r.checkpoints, r.motion);
    if (!('path' in res)) continue;
    const first = r.checkpoints[0];
    const last = r.checkpoints[r.checkpoints.length - 1];
    lines.push(`路线 ${r.id}（${r.motion === 'fly' ? '空中直线' : '地面'}）：(${first.x},${first.y}) → (${last.x},${last.y})，长度约 ${pathLength(res.path).toFixed(1)} 格`);
    if (r.motion === 'walk') {
      // Mark every tile the path crosses (waypoints are corner points; walk the segments).
      for (let i = 1; i < res.path.length; i++) {
        const a = res.path[i - 1];
        const b = res.path[i];
        const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        for (let k = 0; k <= steps; k++) onPath.add(`${Math.floor(a.x + ((b.x - a.x) * k) / (steps || 1))},${Math.floor(a.y + ((b.y - a.y) * k) / (steps || 1))}`);
      }
    }
  }
  let meleeOnPath = 0;
  let rangedNearPath = 0;
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const d = grid.deployable(x, y);
      if (d === 'melee' && onPath.has(`${x},${y}`)) meleeOnPath++;
      if (d === 'ranged' && [...onPath].some((k) => {
        const [px, py] = k.split(',').map(Number);
        return Math.abs(px - x) + Math.abs(py - y) <= 2;
      })) rangedNearPath++;
    }
  }
  lines.push(`地面路线上可放近战的格子：${meleeOnPath}；路线 2 格内可放远程的高台：${rangedNearPath}`);
  const spawner = new WaveSpawner(level.waves);
  const counts = new Map<string, number>();
  for (const e of spawner.due(Infinity)) counts.set(e.enemy, (counts.get(e.enemy) ?? 0) + 1);
  lines.push(`敌人共 ${spawner.total} 个（${[...counts].map(([k, n]) => `${k}×${n}`).join('，')}），最后一个在 ${spawner.lastSpawnTime}s 出现`);
  return lines.join('\n');
}

function summarize(host: AgentHost, kind: EditableKind): string {
  const c = host.content();
  if (kind === 'level') {
    return [...c.levels.values()]
      .map((l) => `${l.id} | ${l.name} | ${l.category === 'sandbox' ? '沙盒' : '主线'} | ${l.tiles[0].length}×${l.tiles.length} | 路线 ${l.routes.length} | 敌人 ${new WaveSpawner(l.waves).total}`)
      .join('\n');
  }
  if (kind === 'operator') {
    return [...c.operators.values()]
      .map((o) => `${o.id} | ${o.name} | ${o.class} ${o.rarity}★ | cost ${o.cost} hp ${o.hp} atk ${o.atk} def ${o.def} res ${o.res} | 技能: ${o.skills.map((s) => s.name).join('、') || '无'}`)
      .join('\n');
  }
  return [...c.enemies.values()]
    .map((e) => `${e.id} | ${e.name} | ${e.level} ${e.motion} | hp ${e.hp} atk ${e.atk} def ${e.def} res ${e.res} speed ${e.speed} | 阶段 ${e.phases.length + 1}`)
    .join('\n');
}

export class Agent {
  history: ChatMessage[] = [];
  /** Levels created in this conversation; only these may be overwritten. */
  private readonly ownLevels = new Set<string>();

  constructor(
    private readonly host: AgentHost,
    private readonly transport: Transport,
  ) {}

  reset(): void {
    this.history = [];
    this.ownLevels.clear();
  }

  /** After an abort/error: answer dangling tool calls so the next request is well-formed. */
  repair(): void {
    const last = this.history.at(-1);
    if (last?.role !== 'assistant') return;
    const calls = last.parts.filter((p): p is Extract<Part, { type: 'tool_call' }> => p.type === 'tool_call');
    if (calls.length) {
      this.history.push({ role: 'user', parts: calls.map((c) => ({ type: 'tool_result', id: c.id, name: c.name, content: '已被用户中断，未执行。', isError: true })) });
    }
  }

  private async runTool(call: Extract<Part, { type: 'tool_call' }>, emit: (e: AgentEvent) => void): Promise<Part> {
    const result = (content: string, isError = false): Part => ({ type: 'tool_result', id: call.id, name: call.name, content, isError });
    const kind = call.args.kind as EditableKind;
    if (!KINDS.includes(kind)) {
      emit({ type: 'tool', name: call.name, summary: `拒绝：未知类型 ${String(call.args.kind)}`, ok: false });
      return result('kind 只能是 operator、enemy 或 level。', true);
    }
    if (call.name === 'list_content') {
      emit({ type: 'tool', name: call.name, summary: `查看${KIND_NAME[kind]}列表`, ok: true });
      return result(summarize(this.host, kind) || '（空）');
    }
    if (call.name === 'get_content') {
      const id = String(call.args.id ?? '');
      const data = rawData(this.host, kind, id);
      emit({ type: 'tool', name: call.name, summary: `读取${KIND_NAME[kind]} ${id}`, ok: !!data });
      return data ? result(JSON.stringify(data, null, 2)) : result(`找不到 id 为 "${id}" 的${KIND_NAME[kind]}`, true);
    }
    if (call.name === 'save_content') {
      let data: Record<string, unknown>;
      try {
        const v = typeof call.args.json === 'string' ? JSON.parse(call.args.json) : call.args.json;
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('需要一个 JSON 对象');
        data = v as Record<string, unknown>;
      } catch (err) {
        emit({ type: 'tool', name: call.name, summary: 'JSON 无法解析', ok: false, detail: (err as Error).message });
        return result(`JSON 解析失败：${(err as Error).message}`, true);
      }
      const id = data.id;
      if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
        emit({ type: 'tool', name: call.name, summary: 'id 无效', ok: false });
        return result('id 只能使用小写字母、数字和连字符，并以字母或数字开头（最多 64 个字符）', true);
      }
      const previous = rawData(this.host, kind, id);
      if (kind === 'level' && previous && !this.ownLevels.has(id)) {
        emit({ type: 'tool', name: call.name, summary: `拒绝覆盖已有关卡 ${id}`, ok: false });
        return result(`关卡 "${id}" 已存在，不能修改已有关卡。请换一个新的 id 创建新关卡。`, true);
      }
      // Same validation the editor uses: schema, effect params, and cross-references.
      const others = this.host.entries().filter((e) => !(e.kind === kind && (e.data as { id?: unknown })?.id === id));
      const { issues } = loadContent([...others, { source: '__ai__', kind, data }]);
      const mine = issues.find((i) => i.source === '__ai__');
      if (mine) {
        emit({ type: 'tool', name: call.name, summary: `保存${KIND_NAME[kind]} ${id}：校验未通过`, ok: false, detail: mine.messages.join('\n') });
        return result(`校验失败，未保存：\n${mine.messages.join('\n')}`, true);
      }
      const r = await this.host.source.save(kind, data as { id: string });
      if (!r.ok) {
        emit({ type: 'tool', name: call.name, summary: `保存${KIND_NAME[kind]} ${id} 失败`, ok: false, detail: r.errors.join('\n') });
        return result(`保存失败：\n${r.errors.join('\n')}`, true);
      }
      await this.host.reload();
      if (kind === 'level') this.ownLevels.add(id);
      const host = this.host;
      const own = this.ownLevels;
      emit({
        type: 'tool',
        name: call.name,
        summary: `${previous ? '修改' : '新建'}${KIND_NAME[kind]}「${String(data.name ?? id)}」(${id})`,
        ok: true,
        undo: async () => {
          if (previous) await host.source.save(kind, previous as { id: string });
          else {
            await host.source.remove(kind, id);
            own.delete(id);
          }
          await host.reload();
        },
        level: kind === 'level' ? id : undefined,
      });
      if (kind === 'level') {
        const saved = this.host.content().levels.get(id);
        return result(`已保存关卡 ${id}。布局报告：\n${saved ? levelReport(saved) : '（无法生成）'}`);
      }
      return result(`已保存${KIND_NAME[kind]} ${id}。`);
    }
    emit({ type: 'tool', name: call.name, summary: `未知工具 ${call.name}`, ok: false });
    return result(`未知工具：${call.name}`, true);
  }

  /** Send a user message and run the tool loop until the model stops. */
  async send(config: AiConfig, text: string, emit: (e: AgentEvent) => void, signal?: AbortSignal): Promise<void> {
    const focus = this.host.focus();
    const context = focus ? `\n\n（编辑器当前打开的是${KIND_NAME[focus.kind]} ${focus.id}）` : '';
    this.history.push({ role: 'user', parts: [{ type: 'text', text: text + context }] });
    const system = systemPrompt();
    for (let step = 0; step < MAX_STEPS; step++) {
      const r = await this.transport({ config, system, messages: this.history, tools: TOOLS }, signal);
      this.history.push(r.message);
      for (const p of r.message.parts) if (p.type === 'text' && p.text.trim()) emit({ type: 'text', text: p.text });
      if (r.stop === 'refusal') {
        emit({ type: 'notice', text: `模型拒绝了这个请求${r.note ? `：${r.note}` : ''}` });
        return;
      }
      if (r.stop === 'max_tokens') {
        // Tool arguments may be cut off; don't execute them.
        emit({ type: 'notice', text: '回复达到长度上限被截断，请让助手分步完成。' });
        this.history.pop();
        return;
      }
      const calls = r.message.parts.filter((p): p is Extract<Part, { type: 'tool_call' }> => p.type === 'tool_call');
      if (!calls.length) {
        if (r.stop === 'other' && r.note) emit({ type: 'notice', text: r.note });
        return;
      }
      const results: Part[] = [];
      for (const c of calls) results.push(await this.runTool(c, emit));
      // All results of one assistant turn go back in a single user message.
      this.history.push({ role: 'user', parts: results });
    }
    emit({ type: 'notice', text: `已达到单次最多 ${MAX_STEPS} 步，停止执行。可以继续发送消息让助手接着完成。` });
  }
}
