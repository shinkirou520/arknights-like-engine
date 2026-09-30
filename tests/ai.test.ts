import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent, TOOLS, type AgentEvent, type AgentHost } from '../src/ai/agent';
import { runTurn, type ChatMessage, type TurnRequest, type TurnResult } from '../src/ai/protocols';
import { loadContent, type ContentKind, type RawEntry } from '../src/data/registry';
import type { DataSource } from '../src/data/source';
import { LEVEL_SAMPLE } from '../src/manual/manual';
import { content as builtin } from './helpers';

// ---------------------------------------------------------------------------
// Mock provider server: records requests and answers in each protocol's format.
// ---------------------------------------------------------------------------

interface Seen {
  path: string;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
}
let server: Server;
let base = '';
const seen: Seen[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      seen.push({ path: req.url ?? '', headers: req.headers, body });
      const send = (o: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(o));
      };
      if (req.url?.includes('/chat/completions')) {
        send({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_content', arguments: '{"kind":"enemy"}' } }] } }] });
      } else if (req.url?.includes('/v1/messages')) {
        send({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: body.model,
          content: [
            { type: 'text', text: '先看看敌人。' },
            { type: 'tool_use', id: 'tu_1', name: 'get_content', input: { kind: 'enemy', id: 'soldier' } },
          ],
          stop_reason: 'tool_use',
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 5 },
        });
      } else if (req.url?.includes(':generateContent')) {
        send({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: '好的。' }, { functionCall: { name: 'list_content', args: { kind: 'operator' } } }] } }] });
      } else {
        res.writeHead(404).end('{}');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const history: ChatMessage[] = [
  { role: 'user', parts: [{ type: 'text', text: '改一下士兵' }] },
  { role: 'assistant', parts: [{ type: 'tool_call', id: 'x1', name: 'list_content', args: { kind: 'enemy' } }] },
  { role: 'user', parts: [{ type: 'tool_result', id: 'x1', name: 'list_content', content: 'soldier | 士兵' }] },
];
const req = (protocol: 'openai' | 'anthropic' | 'gemini', path = ''): TurnRequest => ({
  config: { protocol, baseUrl: base + path, apiKey: 'test-key', model: 'm1' },
  system: 'SYS',
  messages: history,
  tools: TOOLS,
});

describe('protocol adapters', () => {
  it('OpenAI Chat Completions: request shape and tool call parsing', async () => {
    const r = await runTurn(req('openai', '/v1'));
    const s = seen.at(-1)!;
    expect(s.path).toBe('/v1/chat/completions');
    expect(s.headers.authorization).toBe('Bearer test-key');
    const msgs = s.body.messages as { role: string; tool_call_id?: string; tool_calls?: unknown[] }[];
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(msgs[2].tool_calls).toHaveLength(1);
    expect(msgs[3].tool_call_id).toBe('x1');
    expect((s.body.tools as { type: string }[])[0].type).toBe('function');
    expect(r.stop).toBe('tool');
    expect(r.message.parts[0]).toMatchObject({ type: 'tool_call', id: 'c1', name: 'list_content', args: { kind: 'enemy' } });
  });

  it('Anthropic Messages via the SDK: headers, tool_result blocks, raw content replay', async () => {
    const r = await runTurn(req('anthropic'));
    const s = seen.at(-1)!;
    expect(s.path.startsWith('/v1/messages')).toBe(true);
    expect(s.headers['x-api-key']).toBe('test-key');
    expect(s.headers['anthropic-version']).toBeTruthy();
    expect(s.body.system).toBe('SYS');
    expect(s.body.max_tokens).toBe(16000);
    // Custom (non-official) endpoint: no fallbacks field.
    expect(s.body.fallbacks).toBeUndefined();
    const msgs = s.body.messages as { role: string; content: { type: string; tool_use_id?: string }[] }[];
    expect(msgs[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'x1' });
    expect((s.body.tools as { input_schema: unknown }[])[0].input_schema).toBeTruthy();
    expect(r.stop).toBe('tool');
    expect(r.message.parts.map((p) => p.type)).toEqual(['text', 'tool_call']);
    expect(r.message.raw?.protocol).toBe('anthropic');
    // The next request replays the assistant turn's raw content verbatim.
    await runTurn({ ...req('anthropic'), messages: [...history, r.message, { role: 'user', parts: [{ type: 'tool_result', id: 'tu_1', name: 'get_content', content: '{}' }] }] });
    const next = seen.at(-1)!.body.messages as { role: string; content: unknown }[];
    expect(next[3].content).toEqual((r.message.raw as { content: unknown }).content);
  });

  it('Gemini generateContent: system instruction, function responses, parsing', async () => {
    const r = await runTurn(req('gemini'));
    const s = seen.at(-1)!;
    expect(s.path).toBe('/v1beta/models/m1:generateContent');
    expect(s.headers['x-goog-api-key']).toBe('test-key');
    expect(s.body.systemInstruction).toEqual({ parts: [{ text: 'SYS' }] });
    const contents = s.body.contents as { role: string; parts: Record<string, unknown>[] }[];
    expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(contents[2].parts[0].functionResponse).toMatchObject({ name: 'list_content' });
    expect((s.body.tools as { functionDeclarations: unknown[] }[])[0].functionDeclarations).toHaveLength(TOOLS.length);
    expect(r.stop).toBe('tool');
    expect(r.message.parts.map((p) => p.type)).toEqual(['text', 'tool_call']);
  });

  it('rejects missing keys and bad URLs before calling anyone', async () => {
    await expect(runTurn({ ...req('openai'), config: { protocol: 'openai', baseUrl: base, apiKey: '', model: 'x' } })).rejects.toThrow(/API Key/);
    await expect(runTurn({ ...req('openai'), config: { protocol: 'openai', baseUrl: 'file:///etc', apiKey: 'k', model: 'x' } })).rejects.toThrow(/Base URL/);
  });
});

// ---------------------------------------------------------------------------
// Agent tool loop with a scripted model and an in-memory data source.
// ---------------------------------------------------------------------------

function memoryHost(): AgentHost & { saved: RawEntry[] } {
  const entries: RawEntry[] = [
    ...[...builtin.operators.values()].map((d) => ({ source: `op:${d.id}`, kind: 'operator' as const, data: d })),
    ...[...builtin.enemies.values()].map((d) => ({ source: `en:${d.id}`, kind: 'enemy' as const, data: d })),
    ...[...builtin.levels.values()].map((d) => ({ source: `lv:${d.id}`, kind: 'level' as const, data: d })),
  ];
  let content = loadContent(entries).content;
  const saved: RawEntry[] = [];
  const upsert = (kind: ContentKind, data: { id: string }) => {
    const i = entries.findIndex((e) => e.kind === kind && (e.data as { id: string }).id === data.id);
    const entry = { source: `${kind}:${data.id}`, kind, data };
    if (i >= 0) entries[i] = entry;
    else entries.push(entry);
    saved.push(entry);
  };
  const source = {
    mode: 'local',
    save: async (kind: ContentKind, data: { id: string }) => (upsert(kind, data), { ok: true }),
    remove: async (kind: ContentKind, id: string) => {
      const i = entries.findIndex((e) => e.kind === kind && (e.data as { id: string }).id === id);
      if (i >= 0) entries.splice(i, 1);
    },
  } as unknown as DataSource;
  return {
    saved,
    source,
    content: () => content,
    entries: () => entries,
    reload: async () => {
      content = loadContent(entries).content;
    },
    focus: () => ({ kind: 'enemy', id: 'soldier' }),
  };
}

/** A fake model that plays a fixed list of turns. */
function scripted(turns: ChatMessage['parts'][]) {
  const requests: TurnRequest[] = [];
  const transport = async (r: TurnRequest): Promise<TurnResult> => {
    requests.push(structuredClone(r));
    const parts = turns.shift() ?? [{ type: 'text', text: '完成' }];
    return { message: { role: 'assistant', parts }, stop: parts.some((p) => p.type === 'tool_call') ? 'tool' : 'end' };
  };
  return { transport, requests };
}

const cfg = { protocol: 'openai' as const, baseUrl: 'http://x', apiKey: 'k', model: 'm' };

describe('assistant agent', () => {
  it('never overwrites an existing level', async () => {
    const host = memoryHost();
    const existing = JSON.stringify({ ...structuredClone(builtin.levels.get('1-1')!), name: '改难' });
    const { transport, requests } = scripted([[{ type: 'tool_call', id: 't1', name: 'save_content', args: { kind: 'level', json: existing } }]]);
    const events: AgentEvent[] = [];
    await new Agent(host, transport).send(cfg, '把 1-1 改难一点', (e) => events.push(e));
    expect(host.saved).toEqual([]);
    const result = requests[1].messages.at(-1)!.parts[0];
    expect(result).toMatchObject({ type: 'tool_result', isError: true });
    expect((result as { content: string }).content).toMatch(/不能修改已有关卡/);
  });

  it('creates new levels, reports the layout, and may revise its own level', async () => {
    const host = memoryHost();
    const level = { ...LEVEL_SAMPLE, id: 'ai-map' };
    const { transport, requests } = scripted([
      [{ type: 'tool_call', id: 'a', name: 'save_content', args: { kind: 'level', json: JSON.stringify({ ...level, tiles: level.tiles.map((r) => r.replace('.......', '###....')) }) } }],
      [{ type: 'tool_call', id: 'b', name: 'save_content', args: { kind: 'level', json: JSON.stringify(level) } }],
      [{ type: 'tool_call', id: 'c', name: 'save_content', args: { kind: 'level', json: JSON.stringify({ ...level, name: '岔路 II' }) } }],
      [{ type: 'text', text: '地图已完成。' }],
    ]);
    const events: AgentEvent[] = [];
    await new Agent(host, transport).send(cfg, '做一张新地图', (e) => events.push(e));
    // A blocked route is rejected by validation first.
    const first = requests[1].messages.at(-1)!.parts[0] as { content: string; isError?: boolean };
    expect(first.isError).toBe(true);
    expect(first.content).toMatch(/没有可通行路径/);
    // Saved: the result carries the layout report.
    const second = requests[2].messages.at(-1)!.parts[0] as { content: string; isError?: boolean };
    expect(second.isError).toBeFalsy();
    expect(second.content).toMatch(/布局报告/);
    expect(second.content).toMatch(/路线 north（地面）/);
    expect(second.content).toMatch(/敌人共 11 个/);
    // Its own level may be revised in the same conversation.
    expect(host.content().levels.get('ai-map')!.name).toBe('岔路 II');
    expect(events.filter((e) => e.type === 'tool' && e.ok && e.level === 'ai-map')).toHaveLength(2);
  });

  it('level tools can list and read maps', async () => {
    const host = memoryHost();
    const { transport, requests } = scripted([
      [{ type: 'tool_call', id: 'l', name: 'list_content', args: { kind: 'level' } }],
      [{ type: 'tool_call', id: 'g', name: 'get_content', args: { kind: 'level', id: '1-4' } }],
    ]);
    await new Agent(host, transport).send(cfg, '看看有哪些地图', () => {});
    expect((requests[1].messages.at(-1)!.parts[0] as { content: string }).content).toMatch(/1-4 \| 破碎者 \| 主线/);
    expect((requests[2].messages.at(-1)!.parts[0] as { content: string }).content).toMatch(/"tiles"/);
  });

  it('rejects unknown kinds', async () => {
    const host = memoryHost();
    const { transport, requests } = scripted([[{ type: 'tool_call', id: 't1', name: 'list_content', args: { kind: 'record' } }]]);
    await new Agent(host, transport).send(cfg, 'x', () => {});
    expect(requests[1].messages.at(-1)!.parts[0]).toMatchObject({ isError: true });
  });

  it('returns validation errors to the model, then saves the corrected version and can undo', async () => {
    const host = memoryHost();
    const soldier = structuredClone(builtin.enemies.get('soldier')!);
    const bad = { ...soldier, hp: -5 };
    const good = { ...soldier, hp: 2500, name: '强化士兵' };
    const { transport, requests } = scripted([
      [{ type: 'tool_call', id: 'a', name: 'get_content', args: { kind: 'enemy', id: 'soldier' } }],
      [{ type: 'tool_call', id: 'b', name: 'save_content', args: { kind: 'enemy', json: JSON.stringify(bad) } }],
      [{ type: 'tool_call', id: 'c', name: 'save_content', args: { kind: 'enemy', json: JSON.stringify(good) } }],
      [{ type: 'text', text: '已把士兵生命提高到 2500。' }],
    ]);
    const events: AgentEvent[] = [];
    await new Agent(host, transport).send(cfg, '士兵太弱了', (e) => events.push(e));
    // The user message carries the editor focus.
    expect((requests[0].messages[0].parts[0] as { text: string }).text).toMatch(/敌人 soldier/);
    // Tool result for the bad save explains the error.
    const badResult = requests[2].messages.at(-1)!.parts[0] as { content: string; isError?: boolean };
    expect(badResult.isError).toBe(true);
    expect(badResult.content).toMatch(/hp/);
    expect(host.content().enemies.get('soldier')!.hp).toBe(2500);
    const saveEvent = events.find((e): e is Extract<AgentEvent, { type: 'tool' }> => e.type === 'tool' && e.ok && !!e.undo)!;
    await saveEvent.undo!();
    expect(host.content().enemies.get('soldier')!.hp).toBe(soldier.hp);
    expect(events.at(-1)).toEqual({ type: 'text', text: '已把士兵生命提高到 2500。' });
  });

  it('repairs dangling tool calls after an interruption', () => {
    const agent = new Agent(memoryHost(), scripted([]).transport);
    agent.history.push({ role: 'user', parts: [{ type: 'text', text: 'hi' }] }, { role: 'assistant', parts: [{ type: 'tool_call', id: 'z', name: 'list_content', args: {} }] });
    agent.repair();
    expect(agent.history.at(-1)).toMatchObject({ role: 'user', parts: [{ type: 'tool_result', id: 'z', isError: true }] });
  });

  it('the system prompt carries the manual and the edit restriction', async () => {
    const { transport, requests } = scripted([[{ type: 'text', text: 'ok' }]]);
    await new Agent(memoryHost(), transport).send(cfg, 'hi', () => {});
    expect(requests[0].system).toMatch(/不能修改或覆盖已有关卡/);
    expect(requests[0].system).toMatch(/关卡格式与地图设计/);
    expect(requests[0].system).toMatch(/applyStatus/);
    expect(requests[0].tools.map((t) => t.name)).toEqual(['list_content', 'get_content', 'save_content']);
  });
});
