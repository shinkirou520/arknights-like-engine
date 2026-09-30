import { readStorage, writeStorage, type DataSource } from '../data/source';
import { h, toast } from '../ui/dom';
import { renderMarkdown } from '../ui/markdown';
import { Agent, type AgentEvent, type AgentHost } from './agent';
import { PROTOCOL_DEFAULTS, runTurn, type AiConfig, type Protocol, type TurnRequest, type TurnResult } from './protocols';

const CONFIG_KEY = 'ak.ai.config';
const KEY_KEY = 'ak.ai.key';

interface StoredConfig {
  protocol: Protocol;
  baseUrl: Record<Protocol, string>;
  model: Record<Protocol, string>;
  remember: boolean;
}

function loadConfig(): StoredConfig {
  const d = readStorage<Partial<StoredConfig>>(CONFIG_KEY, {});
  return {
    protocol: d.protocol ?? 'anthropic',
    baseUrl: { openai: PROTOCOL_DEFAULTS.openai.baseUrl, anthropic: PROTOCOL_DEFAULTS.anthropic.baseUrl, gemini: PROTOCOL_DEFAULTS.gemini.baseUrl, ...d.baseUrl },
    model: { openai: PROTOCOL_DEFAULTS.openai.model, anthropic: PROTOCOL_DEFAULTS.anthropic.model, gemini: PROTOCOL_DEFAULTS.gemini.model, ...d.model },
    remember: d.remember ?? false,
  };
}

/** API keys: kept per protocol, in localStorage only when "remember" is on (else this tab's sessionStorage). */
function loadKey(p: Protocol): string {
  try {
    return (JSON.parse(localStorage.getItem(KEY_KEY) ?? sessionStorage.getItem(KEY_KEY) ?? '{}') as Record<string, string>)[p] ?? '';
  } catch {
    return '';
  }
}

function saveKey(p: Protocol, key: string, remember: boolean): void {
  try {
    const all = JSON.parse(localStorage.getItem(KEY_KEY) ?? sessionStorage.getItem(KEY_KEY) ?? '{}') as Record<string, string>;
    all[p] = key;
    localStorage.removeItem(KEY_KEY);
    sessionStorage.removeItem(KEY_KEY);
    (remember ? localStorage : sessionStorage).setItem(KEY_KEY, JSON.stringify(all));
  } catch {
    // Storage unavailable: the key only lives in memory for this page.
  }
}

function transportFor(source: DataSource) {
  if (source.mode === 'local') return (req: TurnRequest, signal?: AbortSignal) => runTurn(req, signal);
  return async (req: TurnRequest, signal?: AbortSignal): Promise<TurnResult> => {
    const r = await fetch('/api/ai/turn', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req), signal });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok) throw new Error((j as { error?: string }).error ?? `HTTP ${r.status}`);
    return j as TurnResult;
  };
}

const EXAMPLES = [
  '设计一个会给周围友军加防御的 5 星重装干员',
  '把「士兵」改成两阶段：血量低于 40% 时狂暴，攻击 +50%',
  '做一个免疫减速、会隐身般闪避的精英刺客敌人',
  '设计一张三条路线交汇的中等难度新地图，最后出现破碎者',
  '检查所有干员，找出技能描述与实际效果不一致的地方并修正',
];

/** Floating AI assistant (editor). Only edits operators and enemies. */
/** `trigger`: an existing button that opens the panel (otherwise a floating button is added). */
export function mountAiPanel(host: AgentHost, trigger?: HTMLElement): void {
  let cfg = loadConfig();
  let apiKey = loadKey(cfg.protocol);
  const agent = new Agent(host, transportFor(host.source));
  let busy: AbortController | null = null;

  const log = h('div.ai-log');
  const input = h<HTMLTextAreaElement>('textarea.ai-input', { rows: 3, placeholder: '描述你想要的干员或敌人…（Enter 发送，Shift+Enter 换行）' });
  const sendBtn = h<HTMLButtonElement>('button.btn.primary', { onclick: () => (busy ? busy.abort() : void send()) }, '发送');
  const settings = h('div.ai-settings', { hidden: !!apiKey });
  const panel = h(
    'aside.ai-panel.panel',
    { hidden: true },
    h(
      'header',
      h('div.title-block.sm', h('span.zh', 'AI 助手'), h('span.en', 'Assistant')),
      h('span.muted', { style: 'font-size:12px' }, '编辑干员、敌人 · 创建地图'),
      h('div', { style: 'flex:1' }),
      h('button.btn.sm', { title: '设置', onclick: () => (settings.hidden = !settings.hidden) }, '设置'),
      h('button.btn.sm', { title: '清空对话', onclick: () => (agent.reset(), log.replaceChildren(), intro()) }, '清空'),
      h('button.btn.sm.ghost', { onclick: () => (panel.hidden || toggle()) }, '✕'),
    ),
    settings,
    log,
    h('div.ai-compose', input, sendBtn),
  );
  const toggle = () => {
    panel.hidden = !panel.hidden;
    trigger?.classList.toggle('on', !panel.hidden);
    if (!panel.hidden) input.focus();
  };
  if (trigger) {
    trigger.addEventListener('click', toggle);
    panel.classList.add('docked');
    document.body.append(panel);
  } else {
    document.body.append(panel, h('button.ai-fab', { title: 'AI 助手', onclick: toggle }, h('span', 'AI'), '助手'));
  }

  function renderSettings(): void {
    const protocol = h<HTMLSelectElement>(
      'select',
      (Object.keys(PROTOCOL_DEFAULTS) as Protocol[]).map((p) => h('option', { value: p, selected: p === cfg.protocol }, PROTOCOL_DEFAULTS[p].label)),
    );
    const base = h<HTMLInputElement>('input', { value: cfg.baseUrl[cfg.protocol] });
    const key = h<HTMLInputElement>('input', { type: 'password', value: apiKey, placeholder: 'API Key', autocomplete: 'off' });
    const model = h<HTMLInputElement>('input', {
      value: cfg.model[cfg.protocol],
      placeholder: cfg.protocol === 'anthropic' ? 'claude-opus-5' : cfg.protocol === 'openai' ? '例如 gpt-… / deepseek-chat / qwen-…' : '例如 gemini-…',
    });
    const remember = h<HTMLInputElement>('input', { type: 'checkbox', checked: cfg.remember });
    const persist = () => {
      cfg.protocol = protocol.value as Protocol;
      cfg.baseUrl[cfg.protocol] = base.value.trim();
      cfg.model[cfg.protocol] = model.value.trim();
      cfg.remember = remember.checked;
      apiKey = key.value.trim();
      writeStorage(CONFIG_KEY, cfg);
      saveKey(cfg.protocol, apiKey, cfg.remember);
    };
    protocol.onchange = () => {
      cfg.protocol = protocol.value as Protocol;
      apiKey = loadKey(cfg.protocol);
      writeStorage(CONFIG_KEY, cfg);
      renderSettings();
    };
    for (const el of [base, key, model]) el.onchange = persist;
    remember.onchange = persist;
    settings.replaceChildren(
      h('label', '协议', protocol),
      h('label', 'Base URL', base),
      h('label', 'API Key', key),
      h('label', '模型', model),
      h('label.check', remember, '在本机记住 API Key'),
      h(
        'p.muted',
        host.source.mode === 'server'
          ? '请求经本地服务器转发到服务商，API Key 不会写入 data/ 目录。'
          : '浏览器模式：由浏览器直接请求服务商，服务商需要允许跨域；建议用 npm run dev 以服务器模式运行。',
        cfg.protocol === 'anthropic' && /api\.anthropic\.com/.test(cfg.baseUrl.anthropic) ? ' 使用官方 Anthropic 接口时已启用服务端拒答回退（fallbacks）。' : '',
      ),
    );
  }

  function add(el: HTMLElement): void {
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
  }

  function intro(): void {
    add(
      h(
        'div.ai-msg.assistant',
        h('div.md', { innerHTML: renderMarkdown('你好！我可以帮你创建和修改**干员**与**敌人**（调整数值、设计技能和天赋、制作多阶段首领），也可以**创建新地图**（地形、路线、波次）。已有的关卡我不会修改。') }),
        h('div.ai-examples', EXAMPLES.map((t) => h('button.chip', { onclick: () => ((input.value = t), input.focus()) }, t))),
      ),
    );
  }

  function onEvent(e: AgentEvent): void {
    if (e.type === 'text') {
      const md = h('div.md');
      md.innerHTML = renderMarkdown(e.text);
      add(h('div.ai-msg.assistant', md));
    } else if (e.type === 'notice') add(h('div.ai-notice', e.text));
    else {
      const chip = h(
        `div.ai-tool${e.ok ? '.ok' : '.bad'}`,
        h('span', e.ok ? '✓' : '✗'),
        h('span', e.summary),
        e.level && e.ok
          ? [
              h('button.btn.sm', { onclick: () => window.dispatchEvent(new CustomEvent('ak:open-level', { detail: e.level })) }, '在编辑器打开'),
              h('button.btn.sm', { onclick: () => window.open(`index.html#/squad/${encodeURIComponent(e.level!)}`, '_blank') }, '试玩'),
            ]
          : null,
        e.undo
          ? h('button.btn.sm', {
              onclick: async (ev: Event) => {
                const b = ev.currentTarget as HTMLButtonElement;
                b.disabled = true;
                try {
                  await e.undo!();
                  b.textContent = '已撤销';
                  window.dispatchEvent(new CustomEvent('ak:content-changed'));
                } catch (err) {
                  toast(`撤销失败：${(err as Error).message}`, 'error');
                  b.disabled = false;
                }
              },
            }, '撤销')
          : null,
      );
      if (e.detail) chip.title = e.detail;
      add(chip);
      if (e.detail && !e.ok) add(h('pre.ai-detail', e.detail));
      if (e.name === 'save_content' && e.ok) window.dispatchEvent(new CustomEvent('ak:content-changed'));
    }
  }

  async function send(): Promise<void> {
    const text = input.value.trim();
    if (!text) return;
    if (!apiKey) {
      settings.hidden = false;
      toast('请先填写 API Key', 'error');
      return;
    }
    const config: AiConfig = { protocol: cfg.protocol, baseUrl: cfg.baseUrl[cfg.protocol], apiKey, model: cfg.model[cfg.protocol] };
    input.value = '';
    add(h('div.ai-msg.user', text));
    const thinking = h('div.ai-thinking', h('i'), h('i'), h('i'));
    add(thinking);
    busy = new AbortController();
    sendBtn.textContent = '停止';
    try {
      await agent.send(config, text, (e) => {
        thinking.remove();
        onEvent(e);
        add(thinking);
      }, busy.signal);
    } catch (err) {
      agent.repair();
      const msg = (err as Error).name === 'AbortError' ? '已停止。' : `请求失败：${(err as Error).message}`;
      add(h('div.ai-notice.error', msg));
    } finally {
      thinking.remove();
      busy = null;
      sendBtn.textContent = '发送';
    }
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!busy) void send();
    }
  });
  renderSettings();
  intro();
}
