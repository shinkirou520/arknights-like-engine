import { Grid, type Cell } from '../core/grid';
import { buildRoutePath, type Waypoint } from '../core/pathfinding';
import { WaveSpawner } from '../core/waves';
import { detectKind, type ContentKind } from '../data/registry';
import { formatZodError, LevelDef, TILE_CHARS, WaveDef, type TileChar } from '../data/schema';
import { EDITOR_LEVEL_ID, setEditorLevel } from '../data/source';
import { Renderer } from '../render/renderer';
import { THEME, TILE_COLOR, TILE_LABEL } from '../render/theme';
import { ELEVATION } from '../render/view';
import { esc, toast } from '../ui/dom';
import {
  fromLevel,
  loadDraft,
  newDraft,
  resize,
  saveDraft,
  setTile,
  toJson,
  draftToLevel,
  uniqueRouteId,
  validateDraft,
  type Draft,
} from './state';
import type { EditorCtx } from './unit-editor';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const ROUTE_COLORS = ['#ff8a3d', '#3ec1d3', '#c68cff', '#6fe39a', '#ffd27a', '#ff6b9a', '#8fb4ff'];

type Tool = TileChar | 'route';

let ctx: EditorCtx;
let draft: Draft;
let tool: Tool = '.';
let selectedRoute = 0;
let hover: Cell | null = null;
let painting = false;
/** Per-route problems from path preview, shown in the route list. */
let routeErrors = new Map<string, string>();

let renderer: Renderer;
const content = () => ctx.content;

function firstEnemyId(): string {
  return content().enemies.has('soldier') ? 'soldier' : (content().enemies.keys().next().value ?? 'soldier');
}

function routeColor(i: number): string {
  return ROUTE_COLORS[i % ROUTE_COLORS.length];
}

// ---------------------------------------------------------------------------
// Canvas
// ---------------------------------------------------------------------------

function draw(): void {
  const grid = new Grid(draft.tiles);
  renderer.layout(grid, [16, 16, 30, 16]);
  renderer.drawMap(grid, draft.tiles, performance.now() / 1000);
  routeErrors = new Map();

  const g = renderer.ctx;
  const v = renderer.view;
  const t = v.tile;
  const z = (x: number, y: number) => ELEVATION[grid.tile(x, y)];

  // Selected route last so it draws on top.
  const order = draft.routes.map((_, i) => i).sort((a, b) => Number(a === selectedRoute) - Number(b === selectedRoute));
  for (const i of order) {
    const r = draft.routes[i];
    const cps = r.checkpoints.filter((c) => grid.inBounds(c.x, c.y));
    if (cps.length < 2) continue;
    const res = buildRoutePath(grid, cps, r.motion);
    const color = routeColor(i);
    g.globalAlpha = i === selectedRoute ? 1 : 0.45;
    if ('path' in res) {
      renderer.drawPath(res.path, color, r.motion === 'fly');
    } else {
      const { from, to, segment } = res.error;
      routeErrors.set(r.id, `检查点 ${segment} → ${segment + 1} 之间不可通行`);
      // Draw the reachable prefix, then the broken segment in red.
      const ok = buildRoutePath(grid, cps.slice(0, segment), r.motion);
      if ('path' in ok && segment > 1) renderer.drawPath(ok.path, color);
      const broken: Waypoint[] = [
        { x: from.x + 0.5, y: from.y + 0.5, wait: 0 },
        { x: to.x + 0.5, y: to.y + 0.5, wait: 0 },
      ];
      renderer.drawPath(broken, '#e5484d');
    }
    g.globalAlpha = 1;
  }

  // Checkpoint markers.
  draft.routes.forEach((r, i) => {
    const sel = i === selectedRoute;
    r.checkpoints.forEach((c, j) => {
      const cx = v.sx(c.x + 0.5);
      const cy = v.sy(c.y + 0.5, z(c.x, c.y));
      const rad = t * (sel ? 0.2 : 0.13);
      g.fillStyle = routeColor(i);
      g.globalAlpha = sel ? 1 : 0.6;
      g.beginPath();
      g.arc(cx, cy, rad, 0, Math.PI * 2);
      g.fill();
      if (sel) {
        g.fillStyle = '#111';
        g.font = `700 ${Math.round(t * 0.22)}px 'Barlow Condensed', sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(String(j + 1), cx, cy + 1);
        if (c.wait > 0) {
          g.fillStyle = THEME.accent;
          g.font = `${Math.round(t * 0.18)}px sans-serif`;
          g.fillText(`⏱${c.wait}s`, cx, cy + rad + t * 0.14);
        }
      }
      g.globalAlpha = 1;
    });
  });

  if (hover) {
    g.strokeStyle = tool === 'route' ? routeColor(selectedRoute) : THEME.accent;
    g.lineWidth = 2;
    g.strokeRect(v.sx(hover.x) + 1, v.sy(hover.y, z(hover.x, hover.y)) + 1, t - 2, v.depth - 2);
    $('coords').textContent = `(${hover.x}, ${hover.y}) ${TILE_LABEL[grid.tile(hover.x, hover.y)]}`;
  } else {
    $('coords').textContent = '';
  }
}

function cellFromEvent(e: PointerEvent | MouseEvent): Cell | null {
  const r = renderer.canvas.getBoundingClientRect();
  return renderer.cellAt(e.clientX - r.left, e.clientY - r.top, new Grid(draft.tiles));
}

function applyTool(cell: Cell): void {
  if (tool === 'route') {
    const r = draft.routes[selectedRoute];
    if (!r) {
      toast('先添加一条路线');
      return;
    }
    const idx = r.checkpoints.findIndex((c) => c.x === cell.x && c.y === cell.y);
    if (idx >= 0) r.checkpoints.splice(idx, 1);
    else r.checkpoints.push({ x: cell.x, y: cell.y, wait: 0 });
    renderRoutes();
    changed();
  } else if (setTile(draft, cell.x, cell.y, tool)) {
    changed();
  }
}

function bindCanvas(): void {
  const c = renderer.canvas;
  c.addEventListener('pointerdown', (e) => {
    const cell = cellFromEvent(e);
    if (!cell) return;
    if (e.button === 2) {
      const t = draft.tiles[cell.y][cell.x] as TileChar;
      setTool(t);
      return;
    }
    if (e.button !== 0) return;
    painting = tool !== 'route';
    c.setPointerCapture(e.pointerId);
    applyTool(cell);
  });
  c.addEventListener('pointermove', (e) => {
    hover = cellFromEvent(e);
    if (painting && hover) applyTool(hover);
    draw();
  });
  c.addEventListener('pointerup', () => (painting = false));
  c.addEventListener('pointerleave', () => {
    hover = null;
    draw();
  });
  c.addEventListener('contextmenu', (e) => e.preventDefault());
  new ResizeObserver(draw).observe(c);
}

// ---------------------------------------------------------------------------
// Tools panel
// ---------------------------------------------------------------------------

function renderTools(): void {
  const list = $('tool-list');
  const tools: Tool[] = [...TILE_CHARS, 'route'];
  list.replaceChildren(
    ...tools.map((t, i) => {
      const b = document.createElement('button');
      b.className = `tool${t === tool ? ' on' : ''}`;
      if (t === 'route') {
        b.innerHTML = `<span class="sw" style="background:${routeColor(selectedRoute)}">↝</span>路线检查点<kbd>${i + 1}</kbd>`;
      } else {
        const border = t === 'S' ? THEME.spawnStroke : t === 'G' ? THEME.goalStroke : 'rgba(255,255,255,.2)';
        b.innerHTML = `<span class="sw" style="background:${TILE_COLOR[t]};border-color:${border}">${t === '.' || t === '#' ? '' : t}</span>${TILE_LABEL[t]}<kbd>${i + 1}</kbd>`;
      }
      b.onclick = () => setTool(t);
      return b;
    }),
  );
  $<HTMLInputElement>('map-w').value = String(draft.tiles[0].length);
  $<HTMLInputElement>('map-h').value = String(draft.tiles.length);
}

function setTool(t: Tool): void {
  tool = t;
  renderTools();
  draw();
}

// ---------------------------------------------------------------------------
// Right-hand panels
// ---------------------------------------------------------------------------

type NumKey = 'lifePoints' | 'initialCost' | 'costRegen' | 'maxCost' | 'deployLimit' | 'squadSize' | 'seed';

function renderMeta(): void {
  const form = $('meta-form');
  const text = (key: 'id' | 'name', label: string) =>
    `<span>${label}</span><input data-k="${key}" value="${esc(draft[key])}" />`;
  const num = (key: NumKey, label: string, step = 1) =>
    `<span>${label}</span><input type="number" step="${step}" data-n="${key}" value="${draft[key]}" />`;
  form.innerHTML = `
    ${text('id', 'ID')}
    ${text('name', '名称')}
    <span>描述</span><textarea data-k="description">${esc(draft.description)}</textarea>
    ${num('lifePoints', '生命值')}
    ${num('initialCost', '初始费用')}
    ${num('costRegen', '费用/秒', 0.1)}
    ${num('maxCost', '费用上限')}
    ${num('deployLimit', '部署上限')}
    ${num('squadSize', '编队人数')}
    <span>类别</span><select data-cat><option value="main"${draft.category !== 'sandbox' ? ' selected' : ''}>主线</option><option value="sandbox"${draft.category === 'sandbox' ? ' selected' : ''}>沙盒（测试用，不计入主线）</option></select>
    ${num('seed', '随机种子')}`;
  form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-k]').forEach((el) => {
    el.oninput = () => {
      draft[el.dataset.k as 'id' | 'name' | 'description'] = el.value;
      changed();
    };
  });
  form.querySelectorAll<HTMLInputElement>('[data-n]').forEach((el) => {
    el.oninput = () => {
      draft[el.dataset.n as NumKey] = Number(el.value);
      changed();
    };
  });
  const cat = form.querySelector<HTMLSelectElement>('[data-cat]')!;
  cat.onchange = () => {
    draft.category = cat.value as 'main' | 'sandbox';
    changed();
  };
}

function renderRoutes(): void {
  const list = $('route-list');
  list.replaceChildren(
    ...draft.routes.map((r, i) => {
      const box = document.createElement('div');
      box.className = `route${i === selectedRoute ? ' on' : ''}`;
      box.innerHTML = `
        <div class="head">
          <span class="dot" style="background:${routeColor(i)}"></span>
          <input class="rid" value="${esc(r.id)}" />
          <select class="motion">
            <option value="walk"${r.motion === 'walk' ? ' selected' : ''}>地面</option>
            <option value="fly"${r.motion === 'fly' ? ' selected' : ''}>空中（直线）</option>
          </select>
          <span style="flex:1"></span>
          <button class="x del" title="删除路线">✕</button>
        </div>
        ${
          i === selectedRoute
            ? `<div class="cps">${r.checkpoints
                .map(
                  (c, j) => `
                <div class="cp" data-j="${j}">
                  <span>${j + 1}.</span> (${c.x}, ${c.y})
                  <label>等待 <input type="number" min="0" step="0.5" class="wait" value="${c.wait}" /> s</label>
                  <button class="x cp-del" title="删除检查点">✕</button>
                </div>`,
                )
                .join('')}${r.checkpoints.length ? '' : '<span class="muted">点击地图添加检查点</span>'}</div>`
            : `<div class="muted" style="font-size:12px;margin-top:4px">${r.checkpoints.length} 个检查点</div>`
        }
        ${routeErrors.get(r.id) ? `<div class="err">${esc(routeErrors.get(r.id)!)}</div>` : ''}`;
      box.onclick = (e) => {
        if ((e.target as HTMLElement).closest('input,select,button')) return;
        selectedRoute = i;
        tool = 'route';
        renderTools();
        renderRoutes();
        draw();
      };
      const rid = box.querySelector<HTMLInputElement>('.rid')!;
      rid.onchange = () => {
        const old = r.id;
        const next = rid.value.trim();
        if (!next || draft.routes.some((o) => o !== r && o.id === next)) {
          toast('路线 id 不能为空或重复');
          rid.value = old;
          return;
        }
        r.id = next;
        for (const w of draft.waves) if (w.route === old) w.route = next;
        renderWaves();
        changed();
      };
      box.querySelector<HTMLSelectElement>('.motion')!.onchange = (e) => {
        r.motion = (e.target as HTMLSelectElement).value as 'walk' | 'fly';
        changed();
      };
      box.querySelector<HTMLButtonElement>('.del')!.onclick = () => {
        if (draft.waves.some((w) => w.route === r.id) && !confirm(`有波次使用路线 "${r.id}"，仍然删除？`)) return;
        draft.routes.splice(i, 1);
        selectedRoute = Math.max(0, Math.min(selectedRoute, draft.routes.length - 1));
        renderRoutes();
        renderWaves();
        changed();
      };
      box.querySelectorAll<HTMLElement>('.cp').forEach((row) => {
        const j = Number(row.dataset.j);
        row.querySelector<HTMLInputElement>('.wait')!.oninput = (e) => {
          r.checkpoints[j].wait = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
          changed();
        };
        row.querySelector<HTMLButtonElement>('.cp-del')!.onclick = () => {
          r.checkpoints.splice(j, 1);
          renderRoutes();
          changed();
        };
      });
      return box;
    }),
  );
}

function renderWaves(): void {
  const list = $('wave-list');
  const enemyOpts = (sel: string) =>
    [...content().enemies.values()]
      .map((e) => `<option value="${esc(e.id)}"${e.id === sel ? ' selected' : ''}>${esc(e.name)}</option>`)
      .join('') + (content().enemies.has(sel) ? '' : `<option selected value="${esc(sel)}">⚠ ${esc(sel)}</option>`);
  const routeOpts = (sel: string) =>
    draft.routes.map((r) => `<option${r.id === sel ? ' selected' : ''}>${esc(r.id)}</option>`).join('') +
    (draft.routes.some((r) => r.id === sel) ? '' : `<option selected value="${esc(sel)}">⚠ ${esc(sel)}</option>`);
  list.innerHTML = `
    <div class="wave wave-head"><span>时间(s)</span><span>敌人</span><span>路线</span><span>数量</span><span>间隔</span><span></span></div>
    ${draft.waves
      .map(
        (w, i) => `
      <div class="wave" data-i="${i}">
        <input type="number" min="0" step="0.5" data-f="time" value="${w.time}" />
        <select data-f="enemy">${enemyOpts(w.enemy)}</select>
        <select data-f="route">${routeOpts(w.route)}</select>
        <input type="number" min="1" data-f="count" value="${w.count}" />
        <input type="number" min="0" step="0.5" data-f="interval" value="${w.interval}" />
        <button class="x" title="删除">✕</button>
      </div>`,
      )
      .join('')}`;
  list.querySelectorAll<HTMLElement>('.wave[data-i]').forEach((row) => {
    const w = draft.waves[Number(row.dataset.i)];
    row.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-f]').forEach((el) => {
      el.oninput = () => {
        const f = el.dataset.f as keyof typeof w;
        if (f === 'enemy' || f === 'route') w[f] = el.value;
        else w[f] = Number(el.value);
        changed();
      };
    });
    row.querySelector<HTMLButtonElement>('.x')!.onclick = () => {
      draft.waves.splice(Number(row.dataset.i), 1);
      renderWaves();
      changed();
    };
  });
}

/** One dot per spawn, one lane per route. */
function renderTimeline(): void {
  const waves = draft.waves.flatMap((w) => {
    const r = WaveDef.safeParse(w);
    return r.success ? [r.data] : [];
  });
  const box = $('timeline');
  if (!waves.length) {
    box.innerHTML = '';
    return;
  }
  const spawner = new WaveSpawner(waves);
  const end = Math.max(10, spawner.lastSpawnTime);
  const entries = spawner.due(Infinity);
  const lanes = draft.routes.map((r) => r.id);
  const W = 330;
  const lh = 16;
  const H = lanes.length * lh + 18;
  const x = (t: number) => 34 + (t / end) * (W - 44);
  const ticks = Array.from({ length: 5 }, (_, i) => (end / 4) * i);
  box.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="出怪时间轴">
      ${lanes
        .map(
          (id, i) =>
            `<text x="0" y="${i * lh + 11}" font-size="10" fill="${routeColor(i)}">${esc(id.slice(0, 5))}</text>
             <line x1="34" x2="${W - 10}" y1="${i * lh + 8}" y2="${i * lh + 8}" stroke="#353a41" />`,
        )
        .join('')}
      ${entries
        .map((e) => {
          const lane = lanes.indexOf(e.route);
          const color = content().enemies.get(e.enemy)?.color ?? '#c84040';
          return lane < 0 ? '' : `<circle cx="${x(e.time)}" cy="${lane * lh + 8}" r="4" fill="${color}"><title>${esc(e.enemy)} @ ${e.time}s</title></circle>`;
        })
        .join('')}
      ${ticks
        .map((t) => `<text x="${x(t)}" y="${H - 2}" font-size="9" fill="#9aa3ad" text-anchor="middle">${Math.round(t)}s</text>`)
        .join('')}
    </svg>
    <div class="muted" style="font-size:12px">共 ${spawner.total} 名敌人，最后一名出现于 ${spawner.lastSpawnTime}s</div>`;
}

function renderRoster(): void {
  const box = $('roster');
  box.replaceChildren(
    ...[...content().operators.values()].map((o) => {
      const label = document.createElement('label');
      label.innerHTML = `<input type="checkbox" ${draft.roster.includes(o.id) ? 'checked' : ''} /> ${esc(o.name)}`;
      label.querySelector('input')!.onchange = (e) => {
        const on = (e.target as HTMLInputElement).checked;
        draft.roster = on ? [...draft.roster, o.id] : draft.roster.filter((id) => id !== o.id);
        changed();
      };
      return label;
    }),
  );
}

function renderValidation(): boolean {
  const { errors } = validateDraft(draft, content());
  $('validation').innerHTML = errors.length
    ? `<ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`
    : '<span class="ok">✓ 关卡可以试玩</span>';
  $<HTMLButtonElement>('btn-play').disabled = errors.length > 0;
  return errors.length === 0;
}

function renderLevelSelect(): void {
  const sel = $<HTMLSelectElement>('load-level');
  sel.innerHTML =
    '<option value="">载入已有关卡…</option>' +
    [...content().levels.values()]
      .filter((l) => l.id !== EDITOR_LEVEL_ID)
      .map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`)
      .join('');
}

function renderAll(): void {
  renderTools();
  renderMeta();
  draw();
  renderRoutes();
  renderWaves();
  renderRoster();
  renderLevelSelect();
  renderTimeline();
  renderValidation();
}

/** After any edit: redraw map, re-validate, autosave. */
function changed(): void {
  const hadErrors = new Map(routeErrors);
  draw();
  if (hadErrors.size !== routeErrors.size || [...routeErrors].some(([k, v]) => hadErrors.get(k) !== v)) renderRoutes();
  renderTimeline();
  renderValidation();
  saveDraft(draft);
}

// ---------------------------------------------------------------------------
// File actions
// ---------------------------------------------------------------------------

function replaceDraft(d: Draft): void {
  draft = d;
  selectedRoute = 0;
  saveDraft(draft);
  renderAll();
}

async function importFile(file: File): Promise<void> {
  let data: unknown;
  try {
    data = JSON.parse(await file.text());
  } catch (err) {
    toast(`JSON 解析失败：${(err as Error).message}`, 'error');
    return;
  }
  const kind = detectKind(data);
  if (kind === 'level') {
    const r = LevelDef.safeParse(data);
    if (!r.success) {
      alert(`关卡格式有误：\n${formatZodError(r.error).join('\n')}`);
      return;
    }
    replaceDraft(fromLevel(r.data));
    toast(`已载入关卡 ${r.data.name}`);
  } else if (kind) {
    // Operators / enemies / packs become content usable in waves and the roster.
    const items: [ContentKind, unknown][] =
      kind === 'pack'
        ? [
            ...((data as { operators?: unknown[] }).operators ?? []).map((d) => ['operator', d] as [ContentKind, unknown]),
            ...((data as { enemies?: unknown[] }).enemies ?? []).map((d) => ['enemy', d] as [ContentKind, unknown]),
            ...((data as { levels?: unknown[] }).levels ?? []).map((d) => ['level', d] as [ContentKind, unknown]),
          ]
        : [[kind, data]];
    const errors: string[] = [];
    for (const [k, d] of items) {
      const r = await ctx.source.save(k, d as { id: string });
      if (!r.ok) errors.push(`${(d as { id?: string }).id ?? '?'}: ${r.errors.join('；')}`);
    }
    await ctx.reload();
    if (errors.length) alert(`部分内容未能导入：\n${errors.join('\n')}`);
    else toast(`已导入 ${file.name}`);
    renderAll();
  } else {
    toast('无法识别文件内容');
  }
}

function bindActions(): void {
  $('btn-new').onclick = () => {
    if (confirm('新建地图会替换当前编辑内容，确定？')) replaceDraft(newDraft(12, 7, firstEnemyId()));
  };
  $<HTMLSelectElement>('load-level').onchange = (e) => {
    const sel = e.target as HTMLSelectElement;
    const level = content().levels.get(sel.value);
    sel.value = '';
    if (level && confirm(`载入「${level.name}」会替换当前编辑内容，确定？`)) {
      const d = fromLevel(level);
      d.id = `${level.id}-copy`;
      replaceDraft(d);
    }
  };
  $<HTMLInputElement>('import').onchange = (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) void importFile(file).then(() => (input.value = ''));
  };
  $('btn-export').onclick = () => {
    const blob = new Blob([toJson(draft) + '\n'], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${draft.id || 'level'}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  $('btn-play').onclick = () => {
    if (!renderValidation()) return;
    if (!setEditorLevel(draftToLevel(draft))) {
      toast('无法写入浏览器存储');
      return;
    }
    location.href = `index.html#/battle/${EDITOR_LEVEL_ID}`;
  };
  $('btn-save-level').onclick = async () => {
    const { level, errors } = validateDraft(draft, content());
    if (!level) {
      toast(`无法保存：${errors[0]}`, 'error');
      return;
    }
    const r = await ctx.source.save('level', draftToLevel(draft) as { id: string });
    if (!r.ok) toast(`保存失败：${r.errors[0]}`, 'error');
    else {
      toast(ctx.source.mode === 'server' ? `已保存到 data/levels/${draft.id}.json` : '已保存到浏览器');
      await ctx.reload();
      renderLevelSelect();
    }
  };
  $('btn-resize').onclick = () => {
    resize(draft, Number($<HTMLInputElement>('map-w').value), Number($<HTMLInputElement>('map-h').value));
    renderTools();
    renderRoutes();
    changed();
  };
  $('btn-add-route').onclick = () => {
    draft.routes.push({ id: uniqueRouteId(draft), motion: 'walk', checkpoints: [] });
    selectedRoute = draft.routes.length - 1;
    tool = 'route';
    renderTools();
    renderRoutes();
    renderWaves();
    changed();
  };
  $('btn-add-wave').onclick = () => {
    const last = draft.waves[draft.waves.length - 1];
    draft.waves.push({
      time: last ? last.time + last.count * last.interval + 5 : 5,
      enemy: last?.enemy ?? firstEnemyId(),
      route: last?.route ?? draft.routes[0]?.id ?? '',
      count: 3,
      interval: 2,
    });
    renderWaves();
    changed();
  };
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input,textarea,select')) return;
    const tools: Tool[] = [...TILE_CHARS, 'route'];
    const n = Number(e.key);
    if (n >= 1 && n <= tools.length) setTool(tools[n - 1]);
  });
}

export function initLevelEditor(c: EditorCtx): void {
  ctx = c;
  renderer = new Renderer($('canvas'));
  draft = loadDraft() ?? newDraft(12, 7, firstEnemyId());
  draft.squadSize ??= 12;
  bindCanvas();
  bindActions();
  renderAll();
}

/** Open a saved level in the editor (e.g. one the AI assistant just created). */
export function openLevelInEditor(id: string): void {
  const level = content().levels.get(id);
  if (!level) {
    toast(`找不到关卡 ${id}`, 'error');
    return;
  }
  if (!confirm(`在关卡编辑器中打开「${level.name}」？当前的草稿会被替换。`)) return;
  replaceDraft(fromLevel(level));
}

/** Content changed elsewhere (unit editors): refresh the pickers. */
export function refreshLevelEditor(): void {
  if (!ctx) return;
  renderWaves();
  renderRoster();
  renderLevelSelect();
  renderValidation();
}
