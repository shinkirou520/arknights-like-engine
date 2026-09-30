import { effectInfo, effectTypes } from '../core/effects';
import { loadContent, type Content, type RawEntry } from '../data/registry';
import { EnemyDef, OperatorDef, STATUSES } from '../data/schema';
import type { DataSource } from '../data/source';
import { CLASS_ORDER, deckCard, enemyChip, opCard, opDetail } from '../game/components';
import { enemySprite, operatorSprite } from '../render/sprites';
import { h, toast } from '../ui/dom';
import { CLASS_NAME, enemyIcon, iconUrl, images, imgEl, opIcon } from '../ui/icons';
import { formatContent } from '../data/format';
import { pickIcon } from './icon-picker';

export interface EditorCtx {
  source: DataSource;
  content: Content;
  entries: RawEntry[];
  reload(): Promise<void>;
}

type Kind = 'operator' | 'enemy';
type Draft = Record<string, unknown>;

type Field =
  | { kind: 'section'; label: string }
  | { key: string; label: string; kind: 'text' | 'textarea' | 'color' | 'bool' | 'range' }
  | { key: string; label: string; kind: 'number'; step?: number; optional?: boolean; hint?: string }
  | { key: string; label: string; kind: 'select'; options: [string | number, string][] }
  | { key: string; label: string; kind: 'multi'; options: [string, string][] }
  | { key: string; label: string; kind: 'icon'; tint?: string }
  | { key: string; label: string; kind: 'json'; rows?: number; hint?: string };

const ATTACK_TYPES: [string, string][] = [
  ['physical', '物理'],
  ['arts', '法术'],
  ['true', '真实'],
  ['heal', '治疗'],
];

const OPERATOR_FIELDS: Field[] = [
  { kind: 'section', label: '基本信息' },
  { key: 'id', label: 'ID', kind: 'text' },
  { key: 'name', label: '名称', kind: 'text' },
  { key: 'description', label: '简介', kind: 'textarea' },
  { key: 'class', label: '职业', kind: 'select', options: CLASS_ORDER.map((c) => [c, CLASS_NAME[c]]) },
  { key: 'rarity', label: '星级', kind: 'select', options: [1, 2, 3, 4, 5, 6].map((n) => [n, '★'.repeat(n)]) },
  { key: 'position', label: '部署位置', kind: 'select', options: [['melee', '近战位（地面）'], ['ranged', '远程位（高台）']] },
  { key: 'icon', label: '头像图标', kind: 'icon' },
  { key: 'portrait', label: '立绘', kind: 'icon' },
  { key: 'color', label: '主题色', kind: 'color' },
  { kind: 'section', label: '属性' },
  { key: 'cost', label: '部署费用', kind: 'number' },
  { key: 'redeployTime', label: '再部署(秒)', kind: 'number' },
  { key: 'blockCount', label: '阻挡数', kind: 'number' },
  { key: 'hp', label: '生命', kind: 'number', step: 10 },
  { key: 'atk', label: '攻击', kind: 'number', step: 10 },
  { key: 'def', label: '防御', kind: 'number', step: 10 },
  { key: 'res', label: '法抗', kind: 'number' },
  { key: 'attackInterval', label: '攻击间隔(秒)', kind: 'number', step: 0.05 },
  { key: 'attackType', label: '攻击类型', kind: 'select', options: ATTACK_TYPES },
  { key: 'targetCount', label: '同时攻击', kind: 'number' },
  { key: 'canHitAir', label: '可攻击空中', kind: 'bool' },
  { key: 'projectileSpeed', label: '弹道速度', kind: 'number', optional: true, hint: '格/秒，留空为瞬间命中' },
  { kind: 'section', label: '攻击范围（朝右，点击格子切换）' },
  { key: 'range', label: '', kind: 'range' },
  { kind: 'section', label: '天赋' },
  { key: 'talents', label: '', kind: 'json', rows: 6, hint: '[{ "name", "description", "effects": [...] }]，部署时生效' },
];

const ENEMY_FIELDS: Field[] = [
  { kind: 'section', label: '基本信息' },
  { key: 'id', label: 'ID', kind: 'text' },
  { key: 'name', label: '名称', kind: 'text' },
  { key: 'description', label: '简介', kind: 'textarea' },
  { key: 'level', label: '级别', kind: 'select', options: [['normal', '普通'], ['elite', '精英'], ['boss', '首领']] },
  { key: 'icon', label: '图标', kind: 'icon', tint: '#fff4f0' },
  { key: 'color', label: '主题色', kind: 'color' },
  { key: 'motion', label: '移动方式', kind: 'select', options: [['walk', '地面'], ['fly', '空中']] },
  { kind: 'section', label: '属性' },
  { key: 'hp', label: '生命', kind: 'number', step: 50 },
  { key: 'atk', label: '攻击', kind: 'number', step: 10 },
  { key: 'def', label: '防御', kind: 'number', step: 10 },
  { key: 'res', label: '法抗', kind: 'number' },
  { key: 'attackInterval', label: '攻击间隔(秒)', kind: 'number', step: 0.1 },
  { key: 'attackType', label: '攻击类型', kind: 'select', options: ATTACK_TYPES.slice(0, 3) },
  { key: 'speed', label: '移动速度', kind: 'number', step: 0.05, hint: '格/秒' },
  { key: 'blockCost', label: '阻挡占用', kind: 'number', hint: '被阻挡时占用干员几格阻挡数；0 = 仍会被阻挡但不占用' },
  { key: 'unblockable', label: '无法被阻挡', kind: 'bool' },
  { key: 'weight', label: '重量', kind: 'number', hint: '抵抗推拉：被推动的距离 ÷ 重量' },
  { key: 'range', label: '攻击半径', kind: 'number', step: 0.1, hint: '0 = 只攻击阻挡者' },
  { key: 'stopToAttack', label: '攻击时停下', kind: 'bool' },
  { key: 'projectileSpeed', label: '弹道速度', kind: 'number', optional: true },
  { key: 'lifeDamage', label: '进点扣血', kind: 'number' },
  { key: 'radius', label: '体型半径', kind: 'number', step: 0.01 },
  { key: 'immunities', label: '免疫', kind: 'multi', options: [...STATUSES.map((s) => [s, { stun: '眩晕', root: '束缚', silence: '沉默' }[s]] as [string, string]), ['slow', '减速']] },
  { kind: 'section', label: '天赋' },
  { key: 'talents', label: '', kind: 'json', rows: 6, hint: '效果中的「友方/敌方」相对敌人自身而言：enemiesInRange = 附近干员' },
];

function blankOperator(): Draft {
  return {
    id: 'new-operator',
    name: '新干员',
    description: '',
    class: 'guard',
    rarity: 4,
    position: 'melee',
    color: '#8a93a0',
    cost: 15,
    redeployTime: 70,
    blockCount: 2,
    hp: 2000,
    atk: 500,
    def: 300,
    res: 0,
    attackInterval: 1.2,
    attackType: 'physical',
    targetCount: 1,
    canHitAir: false,
    range: ['Ox'],
    talents: [],
    skills: [{ name: '新技能', description: '', spType: 'auto', trigger: 'manual', spCost: 30, initialSp: 10, duration: 10, strike: false, effects: [{ type: 'modifyStat', stat: 'atk', mode: 'pct', value: 0.5 }] }],
  };
}

function blankEnemy(): Draft {
  return {
    id: 'new-enemy',
    name: '新敌人',
    description: '',
    level: 'normal',
    color: '#c84040',
    motion: 'walk',
    hp: 2000,
    atk: 250,
    def: 100,
    res: 0,
    attackInterval: 2,
    attackType: 'physical',
    speed: 1,
    weight: 1,
    blockCost: 1,
    unblockable: false,
    range: 0,
    stopToAttack: false,
    lifeDamage: 1,
    radius: 0.25,
    immunities: [],
    talents: [],
    phases: [],
  };
}

// ---------------------------------------------------------------------------
// Range painter
// ---------------------------------------------------------------------------

const RW = 9;
const RH = 7;
const OX = 2;
const OY = 3;

function rangeToCells(rows: string[]): Set<string> {
  let ox = 0;
  let oy = 0;
  rows.forEach((r, y) => {
    const x = r.indexOf('O');
    if (x >= 0) [ox, oy] = [x, y];
  });
  const set = new Set<string>();
  rows.forEach((r, y) => [...r].forEach((c, x) => c.toLowerCase() === 'x' && set.add(`${x - ox + OX},${y - oy + OY}`)));
  return set;
}

function cellsToRange(set: Set<string>): string[] {
  const pts = [...set].map((k) => k.split(',').map(Number) as [number, number]);
  const xs = [OX, ...pts.map((p) => p[0])];
  const ys = [OY, ...pts.map((p) => p[1])];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const rows: string[] = [];
  for (let y = y0; y <= y1; y++) {
    let row = '';
    for (let x = x0; x <= x1; x++) row += x === OX && y === OY ? 'O' : set.has(`${x},${y}`) ? 'x' : '.';
    rows.push(row.replace(/\.+$/, '') || '.');
  }
  return rows;
}

function rangePainter(value: string[], onChange: (v: string[]) => void): HTMLElement {
  const set = rangeToCells(value);
  const grid = h('div.range-painter', { style: { gridTemplateColumns: `repeat(${RW}, 26px)` } });
  const render = () => {
    grid.replaceChildren(
      ...Array.from({ length: RW * RH }, (_, i) => {
        const x = i % RW;
        const y = Math.floor(i / RW);
        const key = `${x},${y}`;
        const self = x === OX && y === OY;
        return h(`i${self ? '.o' : set.has(key) ? '.x' : ''}`, {
          title: self ? '干员位置' : `(${x - OX}, ${y - OY})`,
          onclick: () => {
            if (self) return;
            if (set.has(key)) set.delete(key);
            else set.add(key);
            render();
            onChange(cellsToRange(set));
          },
        });
      }),
    );
  };
  render();
  return h('div', grid, h('div.muted', { style: 'font-size:12px;margin-top:4px' }, '白色为干员所在格，朝右为正面，部署时会按朝向旋转。'));
}

// ---------------------------------------------------------------------------
// JSON field with live parse
// ---------------------------------------------------------------------------

function jsonField(value: unknown, rows: number, onChange: (v: unknown) => void): HTMLTextAreaElement {
  const ta = h<HTMLTextAreaElement>('textarea', { rows, spellcheck: false });
  ta.value = JSON.stringify(value ?? [], null, 2);
  ta.oninput = () => {
    try {
      onChange(JSON.parse(ta.value));
      ta.classList.remove('bad');
    } catch {
      ta.classList.add('bad');
    }
  };
  return ta;
}

/** Dropdown that inserts an example effect into a JSON effects textarea. */
function effectInserter(ta: HTMLTextAreaElement, apply: () => void): HTMLElement {
  const sel = h<HTMLSelectElement>(
    'select',
    h('option', { value: '' }, '＋ 插入效果模板…'),
    effectTypes().map((t) => h('option', { value: t, title: effectInfo(t)?.doc ?? '' }, `${t} — ${effectInfo(t)?.doc ?? ''}`.slice(0, 60))),
  );
  sel.onchange = () => {
    const ex = effectInfo(sel.value)?.example;
    sel.value = '';
    if (!ex) return;
    let arr: unknown[];
    try {
      const v = JSON.parse(ta.value || '[]');
      arr = Array.isArray(v) ? v : [];
    } catch {
      toast('当前 JSON 有语法错误，先修正再插入', 'error');
      return;
    }
    arr.push(ex);
    ta.value = JSON.stringify(arr, null, 2);
    apply();
  };
  return sel;
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

export function unitEditor(ctx: EditorCtx, kind: Kind): { el: HTMLElement; current(): string | null } {
  const fields = kind === 'operator' ? OPERATOR_FIELDS : ENEMY_FIELDS;
  const listEl = h('div.ulist');
  const formEl = h('div.uform');
  const previewEl = h('div.upreview');
  const errorsEl = h('div.validation');
  const saveBtn = h<HTMLButtonElement>('button.btn.primary', { onclick: () => void save() }, ctx.source.mode === 'server' ? '保存到服务器' : '保存到浏览器');
  let draft: Draft = kind === 'operator' ? blankOperator() : blankEnemy();
  let originalId: string | null = null;
  /** The stored version the draft started from, to detect outside changes without clobbering edits. */
  let loaded: string | null = null;
  const storedJson = (id: string | null) => {
    const d = id ? defs().find((x) => x.id === id) : undefined;
    return d ? JSON.stringify(d) : null;
  };
  let valid: OperatorDef | EnemyDef | null = null;

  const defs = () => [...(kind === 'operator' ? ctx.content.operators : ctx.content.enemies).values()];

  function renderList(): void {
    listEl.replaceChildren(
      h(
        'div.ulist-head',
        h('button.btn.sm', { onclick: () => edit(kind === 'operator' ? blankOperator() : blankEnemy(), null) }, '＋ 新建'),
        h('button.btn.sm', { onclick: () => edit({ ...structuredClone(draft), id: `${draft.id}-copy` }, null), title: '以当前内容为模板新建' }, '复制'),
      ),
      ...defs().map((d) =>
        h(
          `div.uitem${d.id === originalId ? '.on' : ''}`,
          { onclick: () => edit(structuredClone(d) as Draft, d.id) },
          imgEl(kind === 'operator' ? opIcon(d as OperatorDef) : enemyIcon(d as EnemyDef), '#ffffff'),
          h('div', h('b', d.name), h('small.muted', d.id)),
        ),
      ),
    );
  }

  function edit(d: Draft, id: string | null): void {
    draft = d;
    originalId = id;
    loaded = storedJson(id);
    renderList();
    renderForm();
    changed();
  }

  function input(f: Extract<Field, { key: string }>): HTMLElement {
    const v = draft[f.key];
    const set = (val: unknown) => {
      if (val === undefined || val === '') delete draft[f.key];
      else draft[f.key] = val;
      changed();
    };
    switch (f.kind) {
      case 'text':
      case 'color': {
        const el = h<HTMLInputElement>('input', { type: f.kind, value: String(v ?? (f.kind === 'color' ? '#888888' : '')) });
        el.oninput = () => set(el.value);
        return el;
      }
      case 'textarea': {
        const el = h<HTMLTextAreaElement>('textarea.plain', { rows: 2 });
        el.value = String(v ?? '');
        el.oninput = () => set(el.value);
        return el;
      }
      case 'number': {
        const el = h<HTMLInputElement>('input', { type: 'number', step: f.step ?? 1, value: v ?? '', placeholder: f.optional ? '—' : '' });
        el.oninput = () => set(el.value === '' ? (f.optional ? undefined : 0) : Number(el.value));
        return h('div.with-hint', el, f.hint ? h('small.muted', f.hint) : null);
      }
      case 'select': {
        const el = h<HTMLSelectElement>('select', f.options.map(([val, label]) => h('option', { value: String(val), selected: String(val) === String(v) }, label)));
        el.onchange = () => set(typeof f.options[0][0] === 'number' ? Number(el.value) : el.value);
        return el;
      }
      case 'bool': {
        const el = h<HTMLInputElement>('input', { type: 'checkbox', checked: !!v });
        el.onchange = () => set(el.checked);
        return h('label.check', el, '是');
      }
      case 'multi': {
        const cur = new Set((v as string[] | undefined) ?? []);
        return h(
          'div.multi',
          f.options.map(([val, label]) => {
            const cb = h<HTMLInputElement>('input', { type: 'checkbox', checked: cur.has(val) });
            cb.onchange = () => {
              if (cb.checked) cur.add(val);
              else cur.delete(val);
              set([...cur]);
            };
            return h('label.check', cb, label);
          }),
        );
      }
      case 'icon': {
        const preview = h('div.icon-preview');
        const label = h('small.muted', { style: 'word-break:break-all' });
        const paint = () => {
          const ref = draft[f.key] as string | undefined;
          preview.replaceChildren(ref ? h('img', { src: iconUrl(ref, f.tint ?? '#ffffff') }) : h('span.muted', '默认'));
          label.textContent = ref ? (ref.startsWith('data:') ? '（内嵌图片）' : ref) : '';
        };
        paint();
        return h(
          'div.icon-field',
          preview,
          h('button.btn.sm', {
            onclick: async () => {
              const ref = await pickIcon(draft[f.key] as string | undefined, f.tint);
              if (ref === null) return;
              set(ref || undefined);
              paint();
            },
          }, '选择…'),
          label,
        );
      }
      case 'range':
        return rangePainter((v as string[]) ?? ['O'], (rows) => set(rows));
      case 'json': {
        const ta = jsonField(v, f.rows ?? 6, (val) => set(val));
        return h('div', ta, h('div.json-tools', effectInserterForTalents(ta, (val) => set(val)), f.hint ? h('small.muted', f.hint) : null));
      }
    }
  }

  /** Talent JSON is a list of talents; the inserter appends a talent wrapping the example effect. */
  function effectInserterForTalents(ta: HTMLTextAreaElement, set: (v: unknown) => void): HTMLElement {
    const fake = h<HTMLTextAreaElement>('textarea');
    fake.value = '[]';
    return effectInserter(fake, () => {
      const [effect] = JSON.parse(fake.value);
      fake.value = '[]';
      let list: unknown[] = [];
      try {
        list = JSON.parse(ta.value || '[]');
      } catch {
        /* replaced below */
      }
      list.push({ name: '新天赋', description: '', effects: [effect] });
      ta.value = JSON.stringify(list, null, 2);
      set(list);
    });
  }

  function skillsSection(): HTMLElement {
    const box = h('div.skills');
    const skills = () => (draft.skills as Draft[] | undefined) ?? [];
    const render = () => {
      box.replaceChildren(
        ...skills().map((s, i) => {
          const upd = (k: string, val: unknown) => {
            if (val === undefined || val === '') delete s[k];
            else s[k] = val;
            changed();
          };
          const num = (k: string, label: string, step = 1) => {
            const el = h<HTMLInputElement>('input', { type: 'number', step, value: s[k] ?? 0 });
            el.oninput = () => upd(k, Number(el.value));
            return h('label', label, el);
          };
          const sel = (k: string, label: string, opts: [string, string][]) => {
            const el = h<HTMLSelectElement>('select', opts.map(([v, l]) => h('option', { value: v, selected: s[k] === v }, l)));
            el.onchange = () => upd(k, el.value);
            return h('label', label, el);
          };
          const name = h<HTMLInputElement>('input', { value: String(s.name ?? '') });
          name.oninput = () => upd('name', name.value);
          const desc = h<HTMLTextAreaElement>('textarea.plain', { rows: 2 });
          desc.value = String(s.description ?? '');
          desc.oninput = () => upd('description', desc.value);
          const strike = h<HTMLInputElement>('input', { type: 'checkbox', checked: !!s.strike });
          strike.onchange = () => upd('strike', strike.checked);
          const effects = jsonField(s.effects, 8, (v) => upd('effects', v));
          // Range-changing skills: a checkbox adds/removes a changeRange effect edited with a painter.
          const effList = () => (Array.isArray(s.effects) ? (s.effects as Draft[]) : []);
          const rangeEffect = () => effList().find((x) => x.type === 'changeRange');
          const rangeToggle = h<HTMLInputElement>('input', { type: 'checkbox', checked: !!rangeEffect() });
          rangeToggle.onchange = () => {
            s.effects = rangeToggle.checked
              ? [...effList(), { type: 'changeRange', range: [...((draft.range as string[] | undefined) ?? ['O'])] }]
              : effList().filter((x) => x.type !== 'changeRange');
            render();
            changed();
          };
          const re = rangeEffect();
          const rangeBox = re
            ? h(
                'div.skill-range',
                rangePainter((re.range as string[] | undefined) ?? ['O'], (rows) => {
                  re.range = rows;
                  effects.value = JSON.stringify(s.effects, null, 2);
                  changed();
                }),
                h('small.muted', '技能持续期间使用此范围，结束后恢复原范围（瞬发技能不会生效，请设置持续时间）。'),
              )
            : null;
          const iconBtn = h('button.btn.sm', {
            onclick: async () => {
              const ref = await pickIcon(s.icon as string | undefined, '#ffd23f');
              if (ref === null) return;
              upd('icon', ref || undefined);
              render();
            },
          }, s.icon ? h('img', { src: iconUrl(String(s.icon), '#ffd23f') }) : null, '图标');
          return h(
            'div.skill-edit',
            h('div.skill-head', h('b', `S${i + 1}`), name, iconBtn, h('button.x', { title: '删除技能', onclick: () => (skills().splice(i, 1), render(), changed()) }, '✕')),
            desc,
            h(
              'div.skill-grid',
              sel('spType', 'SP 回复', [['auto', '自动回复'], ['offensive', '攻击回复'], ['defensive', '受击回复']]),
              sel('trigger', '触发', [['manual', '手动'], ['auto', '自动']]),
              num('spCost', 'SP 消耗'),
              num('initialSp', '初始 SP'),
              num('duration', '持续(秒)', 0.5),
              h('label', '强化下次攻击', strike),
            ),
            h('label.check', rangeToggle, '技能期间改变攻击范围'),
            rangeBox,
            h('div.json-tools', h('b', '效果'), effectInserter(effects, () => (upd('effects', JSON.parse(effects.value)), render()))),
            effects,
          );
        }),
        skills().length < 3
          ? h('button.btn.sm', {
              onclick: () => {
                draft.skills = [...skills(), { name: `技能 ${skills().length + 1}`, description: '', spType: 'auto', trigger: 'manual', spCost: 30, initialSp: 0, duration: 0, strike: false, effects: [] }];
                render();
                changed();
              },
            }, '＋ 添加技能（最多 3 个）')
          : '',
      );
    };
    render();
    return box;
  }

  function phasesSection(): HTMLElement {
    const box = h('div.phases');
    const phases = () => (draft.phases as Draft[] | undefined) ?? [];
    const newPhase = (): Draft => ({
      name: `第 ${phases().length + 2} 阶段`,
      description: '',
      trigger: 'death',
      hpBelow: 0.5,
      transition: 2,
      hp: draft.hp,
      effects: [],
    });
    const render = () => {
      const enabled = phases().length > 0;
      const toggle = h<HTMLInputElement>('input', { type: 'checkbox', checked: enabled });
      toggle.onchange = () => {
        draft.phases = toggle.checked ? [newPhase()] : [];
        render();
        changed();
      };
      box.replaceChildren(
        h('label.check', toggle, '启用多阶段（被击倒后复活，或血量低于阈值时转换形态）'),
        enabled ? h('p.muted', { style: 'font-size:12px' }, '第 1 阶段就是上面的基础属性。后续阶段中留空的字段沿用上一阶段；转换期间敌人无法被选中、不受伤害、原地不动。') : '',
        ...(enabled ? phases().map((ph, i) => phaseEditor(ph, i, render)) : []),
        enabled && phases().length < 8 ? h('button.btn.sm', { onclick: () => ((draft.phases = [...phases(), newPhase()]), render(), changed()) }, '＋ 添加阶段') : '',
      );
    };
    render();
    return box;
  }

  function phaseEditor(ph: Draft, i: number, rerender: () => void): HTMLElement {
    const upd = (k: string, val: unknown) => {
      if (val === undefined || val === '') delete ph[k];
      else ph[k] = val;
      changed();
    };
    const text = (k: string, label: string, placeholder = '') => {
      const el = h<HTMLInputElement>('input', { value: String(ph[k] ?? ''), placeholder });
      el.oninput = () => upd(k, el.value || undefined);
      return h('label', label, el);
    };
    const num = (k: string, label: string, step = 1, placeholder = '沿用') => {
      const el = h<HTMLInputElement>('input', { type: 'number', step, value: ph[k] ?? '', placeholder });
      el.oninput = () => upd(k, el.value === '' ? undefined : Number(el.value));
      return h('label', label, el);
    };
    const trigger = h<HTMLSelectElement>(
      'select',
      h('option', { value: 'death', selected: ph.trigger !== 'hp' }, '上一阶段被击倒后（回满血）'),
      h('option', { value: 'hp', selected: ph.trigger === 'hp' }, '生命低于阈值时（保持血量比例）'),
    );
    trigger.onchange = () => (upd('trigger', trigger.value), rerender());
    const atkType = h<HTMLSelectElement>(
      'select',
      [['', '沿用'], ['physical', '物理'], ['arts', '法术'], ['true', '真实']].map(([v, l]) => h('option', { value: v, selected: (ph.attackType ?? '') === v }, l)),
    );
    atkType.onchange = () => upd('attackType', atkType.value || undefined);
    const desc = h<HTMLTextAreaElement>('textarea.plain', { rows: 2, placeholder: '阶段说明（显示在敌人情报中）' });
    desc.value = String(ph.description ?? '');
    desc.oninput = () => upd('description', desc.value);
    const iconPreview = h('span');
    const paintIcon = () => iconPreview.replaceChildren(ph.icon ? h('img', { src: iconUrl(String(ph.icon), '#fff4f0'), style: 'width:22px;height:22px' }) : '沿用');
    paintIcon();
    const iconBtn = h('button.btn.sm', {
      onclick: async () => {
        const ref = await pickIcon(ph.icon as string | undefined, '#fff4f0');
        if (ref === null) return;
        upd('icon', ref || undefined);
        paintIcon();
      },
    }, '图标 ', iconPreview);
    // Immunities: unchecked "override" = inherit.
    const override = h<HTMLInputElement>('input', { type: 'checkbox', checked: Array.isArray(ph.immunities) });
    const immBox = h('div.multi');
    const paintImm = () => {
      const cur = new Set((ph.immunities as string[] | undefined) ?? []);
      immBox.replaceChildren(
        ...(override.checked
          ? ([['stun', '眩晕'], ['root', '束缚'], ['silence', '沉默'], ['slow', '减速']] as const).map(([v, l]) => {
              const cb = h<HTMLInputElement>('input', { type: 'checkbox', checked: cur.has(v) });
              cb.onchange = () => {
                if (cb.checked) cur.add(v);
                else cur.delete(v);
                upd('immunities', [...cur]);
              };
              return h('label.check', cb, l);
            })
          : [h('span.muted', '沿用上一阶段')]),
      );
    };
    override.onchange = () => {
      if (override.checked) ph.immunities = [...((draft.immunities as string[] | undefined) ?? [])];
      else delete ph.immunities;
      paintImm();
      changed();
    };
    paintImm();
    const talentsOn = h<HTMLInputElement>('input', { type: 'checkbox', checked: Array.isArray(ph.talents) });
    const talents = jsonField(ph.talents ?? [], 5, (v) => upd('talents', v));
    talents.hidden = !talentsOn.checked;
    talentsOn.onchange = () => {
      if (talentsOn.checked) ph.talents = [];
      else delete ph.talents;
      talents.value = '[]';
      talents.hidden = !talentsOn.checked;
      changed();
    };
    const effects = jsonField(ph.effects ?? [], 4, (v) => upd('effects', v));
    return h(
      'div.skill-edit.phase-edit',
      h(
        'div.skill-head',
        h('b', `P${i + 2}`),
        text('name', '', '阶段名称'),
        iconBtn,
        h('button.x', { title: '删除阶段', onclick: () => ((draft.phases as Draft[]).splice(i, 1), rerender(), changed()) }, '✕'),
      ),
      desc,
      h('div.skill-grid', h('label', '进入条件', trigger), ph.trigger === 'hp' ? num('hpBelow', '血量比例 ≤', 0.05, '0.5') : '', num('transition', '转换时间(秒)', 0.5, '2')),
      h(
        'div.skill-grid',
        num('hp', '生命', 100),
        num('atk', '攻击', 10),
        num('def', '防御', 10),
        num('res', '法抗'),
        num('attackInterval', '攻击间隔', 0.1),
        num('speed', '移速', 0.05),
        num('range', '攻击半径', 0.1),
        num('projectileSpeed', '弹道速度'),
        h('label', '攻击类型', atkType),
        text('color', '主题色', '#rrggbb，留空沿用'),
      ),
      h('div.json-tools', h('label.check', override, '修改免疫'), immBox),
      h('div.json-tools', h('label.check', talentsOn, '替换天赋'), h('small.muted', '不勾选则沿用上一阶段天赋')),
      talents,
      h('div.json-tools', h('b', '进入阶段时的效果'), effectInserter(effects, () => upd('effects', JSON.parse(effects.value)))),
      effects,
    );
  }

  function renderForm(): void {
    const rows: HTMLElement[] = [];
    for (const f of fields) {
      if (f.kind === 'section') rows.push(h('h4.fsec', f.label));
      else rows.push(h(`div.frow${f.kind === 'range' || f.kind === 'json' ? '.wide' : ''}`, f.label ? h('span.flabel', f.label) : null, input(f)));
    }
    if (kind === 'operator') rows.push(h('h4.fsec', '技能'), skillsSection());
    if (kind === 'enemy') rows.push(h('h4.fsec', '多阶段'), phasesSection());
    rows.push(h('h4.fsec', '参考'), docsBlock());
    formEl.replaceChildren(...rows);
  }

  function docsBlock(): HTMLElement {
    return h(
      'p.muted',
      { style: 'font-size:12px' },
      '效果类型、目标、属性与数据规范见',
      h('a', { href: 'index.html#/manual/effects', target: '_blank' }, '说明书 · 效果参考'),
      '，也可以用上方的「插入效果模板」快速添加。',
    );
  }

  function validate(): string[] {
    const entry: RawEntry = { source: '__draft__', kind, data: draft };
    const base = ctx.entries.filter((e) => {
      const id = (e.data as { id?: unknown })?.id;
      return !(e.kind === kind && (id === originalId || id === draft.id));
    });
    const { content, issues } = loadContent([...base, entry]);
    const mine = issues.find((i) => i.source === '__draft__');
    valid = mine ? null : ((kind === 'operator' ? content.operators : content.enemies).get(String(draft.id)) ?? null);
    return mine?.messages ?? [];
  }

  function changed(): void {
    const errors = validate();
    errorsEl.replaceChildren(errors.length ? h('ul', errors.map((e) => h('li', e))) : h('span.ok', '✓ 数据有效'));
    saveBtn.disabled = errors.length > 0;
    renderPreview();
  }

  function renderPreview(): void {
    if (!valid) return;
    if (kind === 'operator') {
      const d = valid as OperatorDef;
      const token = h<HTMLCanvasElement>('canvas.token', { width: 96, height: 96 });
      const paint = () => {
        const c = token.getContext('2d')!;
        c.clearRect(0, 0, 96, 96);
        c.drawImage(operatorSprite(d, 96), 0, 0);
      };
      paint();
      const off = images.onReady(paint);
      setTimeout(off, 3000);
      previewEl.replaceChildren(h('div.prow', opCard(d), h('div.pcol', deckCard(d), token)), h('div.opdetail', opDetail(d, 0)));
    } else {
      const d = valid as EnemyDef;
      const token = h<HTMLCanvasElement>('canvas.token', { width: 96, height: 96 });
      const paint = () => {
        const c = token.getContext('2d')!;
        c.clearRect(0, 0, 96, 96);
        c.drawImage(enemySprite(d, 96), 0, 0);
      };
      paint();
      const off = images.onReady(paint);
      setTimeout(off, 3000);
      previewEl.replaceChildren(
        h('div.prow', token, enemyChip(d)),
        h(
          'div.edesc',
          h('b', d.name),
          h('p', d.description),
          h('p.muted', `${d.unblockable ? '无法被阻挡' : `阻挡占用 ${d.blockCost}${d.blockCost === 0 ? '（不占用）' : ''}`} · 重量 ${d.weight}`),
          ...d.talents.map((t) => h('p', h('b', `${t.name}：`), t.description)),
          ...d.phases.map((p, i) =>
            h(
              'p',
              h('b', `阶段 ${i + 2}${p.name ? `「${p.name}」` : ''}：`),
              p.trigger === 'death' ? '被击倒后复活' : `生命 ≤ ${Math.round(p.hpBelow * 100)}% 时`,
              p.hp ? `，生命 ${p.hp}` : '',
              p.atk !== undefined ? `，攻击 ${p.atk}` : '',
              p.description ? ` — ${p.description}` : '',
            ),
          ),
        ),
      );
    }
  }

  async function save(): Promise<void> {
    if (validate().length) return;
    const r = await ctx.source.save(kind, draft as { id: string });
    if (!r.ok) {
      errorsEl.replaceChildren(h('ul', r.errors.map((e) => h('li', e))));
      toast('保存失败', 'error');
      return;
    }
    if (originalId && originalId !== draft.id) toast(`已另存为新 ID「${draft.id}」，原「${originalId}」保留`);
    else toast('已保存');
    originalId = String(draft.id);
    await ctx.reload();
    loaded = storedJson(originalId);
    renderList();
  }

  async function remove(): Promise<void> {
    if (!originalId || !confirm(`删除「${originalId}」？`)) return;
    await ctx.source.remove(kind, originalId);
    await ctx.reload();
    if (defs().some((d) => d.id === originalId)) toast(ctx.source.mode === 'local' ? '浏览器模式下只能删除自己导入/创建的内容' : '删除失败', 'error');
    else toast('已删除');
    edit(kind === 'operator' ? blankOperator() : blankEnemy(), null);
  }

  function exportJson(): void {
    let text: string;
    try {
      text = formatContent(kind, draft);
    } catch {
      text = `${JSON.stringify(draft, null, 2)}\n`;
    }
    const blob = new Blob([text], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${draft.id}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const first = defs()[0];
  if (first) edit(structuredClone(first) as Draft, first.id);
  else edit(draft, null);

  // Content changed elsewhere (AI assistant, undo): refresh the list and the open item.
  window.addEventListener('ak:content-changed', () => {
    renderList();
    const d = originalId ? defs().find((x) => x.id === originalId) : undefined;
    if (d && JSON.stringify(d) !== loaded) {
      edit(structuredClone(d) as Draft, d.id);
      toast(`「${d.name}」已被更新，编辑器已刷新`);
    }
  });

  const el = h(
    'div.ueditor',
    listEl,
    h('div.ucenter', formEl),
    h(
      'aside.uside',
      h('div.uactions', saveBtn, h('button.btn', { onclick: exportJson }, '导出 JSON'), h('button.btn.danger', { onclick: () => void remove() }, '删除')),
      errorsEl,
      previewEl,
    ),
  );
  return { el, current: () => originalId };
}
