/**
 * One model turn over three wire protocols: OpenAI Chat Completions, Anthropic Messages
 * (via the official SDK) and Gemini generateContent. Runs in both the browser and Node, so the
 * server can proxy calls (no CORS, key never leaves the machine) and browser-only mode can call
 * providers directly.
 */
import Anthropic from '@anthropic-ai/sdk';

export type Protocol = 'openai' | 'anthropic' | 'gemini';

export interface AiConfig {
  protocol: Protocol;
  /** Provider base URL, e.g. https://api.openai.com/v1, https://api.anthropic.com, https://generativelanguage.googleapis.com */
  baseUrl: string;
  apiKey: string;
  model: string;
}

export const PROTOCOL_DEFAULTS: Record<Protocol, { baseUrl: string; model: string; label: string }> = {
  openai: { baseUrl: 'https://api.openai.com/v1', model: '', label: 'OpenAI 协议（Chat Completions，兼容各类 OpenAI 格式服务）' },
  anthropic: { baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5', label: 'Anthropic Messages' },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com', model: '', label: 'Gemini 协议（generateContent）' },
};

/** Provider-neutral conversation parts. */
export type Part =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; id: string; name: string; content: string; isError?: boolean };

export interface ChatMessage {
  role: 'user' | 'assistant';
  parts: Part[];
  /** Provider-native assistant content, replayed verbatim (keeps thinking blocks / thought signatures). */
  raw?: { protocol: Protocol; content: unknown };
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema subset understood by all three providers (object / string / enum / description). */
  parameters: { type: 'object'; properties: Record<string, unknown>; required: string[] };
}

export interface TurnResult {
  message: ChatMessage;
  stop: 'end' | 'tool' | 'max_tokens' | 'refusal' | 'other';
  /** Human-readable note for unusual stops. */
  note?: string;
}

export interface TurnRequest {
  config: AiConfig;
  system: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
}

const trimSlash = (s: string) => s.replace(/\/+$/, '');

function parseArgs(s: unknown): Record<string, unknown> {
  if (s && typeof s === 'object') return s as Record<string, unknown>;
  try {
    const v = JSON.parse(String(s ?? '{}'));
    return v && typeof v === 'object' ? v : {};
  } catch {
    return { __invalid: String(s) };
  }
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal): Promise<unknown> {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  const text = await r.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (!r.ok) {
    const msg = (json as { error?: { message?: string } } | undefined)?.error?.message ?? text.slice(0, 300);
    throw new Error(`HTTP ${r.status}: ${msg}`);
  }
  return json;
}

// ---------------------------------------------------------------------------
// OpenAI Chat Completions
// ---------------------------------------------------------------------------

async function openaiTurn(req: TurnRequest, signal?: AbortSignal): Promise<TurnResult> {
  const { config } = req;
  const messages: unknown[] = [{ role: 'system', content: req.system }];
  for (const m of req.messages) {
    if (m.role === 'assistant') {
      const text = m.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n');
      const calls = m.parts.filter((p): p is Extract<Part, { type: 'tool_call' }> => p.type === 'tool_call');
      messages.push({
        role: 'assistant',
        content: text || null,
        ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}),
      });
    } else {
      for (const p of m.parts) {
        if (p.type === 'tool_result') messages.push({ role: 'tool', tool_call_id: p.id, content: p.content });
      }
      const text = m.parts.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n');
      if (text) messages.push({ role: 'user', content: text });
    }
  }
  const j = (await postJson(
    `${trimSlash(config.baseUrl)}/chat/completions`,
    { Authorization: `Bearer ${config.apiKey}` },
    {
      model: config.model,
      messages,
      tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
    },
    signal,
  )) as {
    choices?: { finish_reason?: string; message?: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
  };
  const choice = j.choices?.[0];
  if (!choice?.message) throw new Error('响应中没有 choices[0].message');
  const parts: Part[] = [];
  if (choice.message.content) parts.push({ type: 'text', text: choice.message.content });
  for (const c of choice.message.tool_calls ?? []) {
    parts.push({ type: 'tool_call', id: c.id, name: c.function.name, args: parseArgs(c.function.arguments) });
  }
  const fr = choice.finish_reason;
  const stop = parts.some((p) => p.type === 'tool_call') ? 'tool' : fr === 'length' ? 'max_tokens' : fr === 'content_filter' ? 'refusal' : fr === 'stop' ? 'end' : 'other';
  return { message: { role: 'assistant', parts }, stop, note: stop === 'other' ? `finish_reason=${fr}` : undefined };
}

// ---------------------------------------------------------------------------
// Anthropic Messages (official SDK)
// ---------------------------------------------------------------------------

const OFFICIAL_ANTHROPIC = /^https:\/\/api\.anthropic\.com\/?$/;

async function anthropicTurn(req: TurnRequest, signal?: AbortSignal): Promise<TurnResult> {
  const { config } = req;
  const client = new Anthropic({
    apiKey: config.apiKey,
    baseURL: trimSlash(config.baseUrl),
    // The key is the user's own and is entered in their own browser; server mode proxies instead.
    dangerouslyAllowBrowser: true,
  });
  const messages: Anthropic.Beta.BetaMessageParam[] = req.messages.map((m) => {
    if (m.role === 'assistant' && m.raw?.protocol === 'anthropic') {
      // Replay the full content (thinking / fallback blocks included) unchanged.
      return { role: 'assistant', content: m.raw.content as Anthropic.Beta.BetaContentBlockParam[] };
    }
    const content: Anthropic.Beta.BetaContentBlockParam[] = m.parts.map((p) => {
      if (p.type === 'text') return { type: 'text', text: p.text };
      if (p.type === 'tool_call') return { type: 'tool_use', id: p.id, name: p.name, input: p.args };
      return { type: 'tool_result', tool_use_id: p.id, content: p.content, is_error: p.isError };
    });
    return { role: m.role, content };
  });
  // Server-side refusal fallback is on for the official endpoint; compatible proxies may not know the field.
  const fallback = OFFICIAL_ANTHROPIC.test(config.baseUrl.trim());
  const response = await client.beta.messages.create(
    {
      model: config.model || PROTOCOL_DEFAULTS.anthropic.model,
      max_tokens: 16000,
      system: req.system,
      messages,
      tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
      ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    },
    { signal },
  );
  const parts: Part[] = [];
  for (const b of response.content) {
    if (b.type === 'text') parts.push({ type: 'text', text: b.text });
    else if (b.type === 'tool_use') parts.push({ type: 'tool_call', id: b.id, name: b.name, args: parseArgs(b.input) });
  }
  const sr = response.stop_reason;
  const stop = sr === 'refusal' ? 'refusal' : sr === 'max_tokens' ? 'max_tokens' : sr === 'tool_use' ? 'tool' : sr === 'end_turn' ? 'end' : 'other';
  return {
    message: { role: 'assistant', parts, raw: { protocol: 'anthropic', content: response.content } },
    stop,
    note: stop === 'refusal' ? response.stop_details?.explanation ?? undefined : stop === 'other' ? `stop_reason=${sr}` : undefined,
  };
}

// ---------------------------------------------------------------------------
// Gemini generateContent
// ---------------------------------------------------------------------------

async function geminiTurn(req: TurnRequest, signal?: AbortSignal): Promise<TurnResult> {
  const { config } = req;
  const contents: unknown[] = [];
  for (const m of req.messages) {
    if (m.role === 'assistant') {
      if (m.raw?.protocol === 'gemini') contents.push({ role: 'model', parts: m.raw.content });
      else
        contents.push({
          role: 'model',
          parts: m.parts.map((p) => (p.type === 'text' ? { text: p.text } : p.type === 'tool_call' ? { functionCall: { name: p.name, args: p.args } } : { text: '' })),
        });
    } else {
      const parts = m.parts.map((p) =>
        p.type === 'tool_result'
          ? { functionResponse: { name: p.name, response: p.isError ? { error: p.content } : { result: p.content } } }
          : { text: p.type === 'text' ? p.text : '' },
      );
      contents.push({ role: 'user', parts });
    }
  }
  const j = (await postJson(
    `${trimSlash(config.baseUrl)}/v1beta/models/${encodeURIComponent(config.model)}:generateContent`,
    { 'x-goog-api-key': config.apiKey },
    {
      systemInstruction: { parts: [{ text: req.system }] },
      contents,
      tools: [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }],
    },
    signal,
  )) as {
    candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean; functionCall?: { id?: string; name: string; args?: unknown } }[] } }[];
    promptFeedback?: { blockReason?: string };
  };
  const cand = j.candidates?.[0];
  if (!cand) return { message: { role: 'assistant', parts: [] }, stop: 'refusal', note: j.promptFeedback?.blockReason ?? '无候选结果' };
  const rawParts = cand.content?.parts ?? [];
  const parts: Part[] = [];
  let n = 0;
  for (const p of rawParts) {
    if (p.functionCall) parts.push({ type: 'tool_call', id: p.functionCall.id ?? `call_${Date.now()}_${n++}`, name: p.functionCall.name, args: parseArgs(p.functionCall.args) });
    else if (p.text && !p.thought) parts.push({ type: 'text', text: p.text });
  }
  const fr = cand.finishReason;
  const stop = parts.some((p) => p.type === 'tool_call') ? 'tool' : fr === 'MAX_TOKENS' ? 'max_tokens' : fr === 'SAFETY' || fr === 'PROHIBITED_CONTENT' ? 'refusal' : fr === 'STOP' ? 'end' : 'other';
  return { message: { role: 'assistant', parts, raw: { protocol: 'gemini', content: rawParts } }, stop, note: stop === 'other' ? `finishReason=${fr}` : undefined };
}

export function runTurn(req: TurnRequest, signal?: AbortSignal): Promise<TurnResult> {
  if (!req.config.apiKey) return Promise.reject(new Error('未设置 API Key'));
  if (!req.config.model && req.config.protocol !== 'anthropic') return Promise.reject(new Error('未设置模型名称'));
  if (!/^https?:\/\//.test(req.config.baseUrl)) return Promise.reject(new Error('Base URL 必须以 http:// 或 https:// 开头'));
  switch (req.config.protocol) {
    case 'openai':
      return openaiTurn(req, signal);
    case 'anthropic':
      return anthropicTurn(req, signal);
    case 'gemini':
      return geminiTurn(req, signal);
  }
}
