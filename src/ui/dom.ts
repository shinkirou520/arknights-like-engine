import { onBack } from '../platform';

type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, unknown> & {
  class?: string;
  style?: string | Partial<CSSStyleDeclaration> | Record<string, string>;
  dataset?: Record<string, string>;
};

/**
 * Tiny element builder: `h('div.card.selected', { onclick }, 'text', child)`.
 * `on*` props become listeners, `style` accepts an object (custom properties allowed), the rest are attributes.
 */
export function h<T extends HTMLElement = HTMLElement>(sel: string, props?: Props | Child, ...children: Child[]): T {
  const [tag, ...classes] = sel.split('.');
  const el = document.createElement(tag || 'div') as T;
  if (classes.length) el.className = classes.join(' ');
  if (props !== null && typeof props === 'object' && !(props instanceof Node) && !Array.isArray(props)) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = [el.className, v].filter(Boolean).join(' ');
      else if (k === 'style') {
        if (typeof v === 'string') el.setAttribute('style', v);
        else for (const [sk, sv] of Object.entries(v as Record<string, string>)) {
          if (sk.startsWith('--')) el.style.setProperty(sk, sv);
          else (el.style as unknown as Record<string, string>)[sk] = sv;
        }
      } else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
      else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  } else if (props !== undefined) {
    children.unshift(props as Child);
  }
  append(el, children);
  return el;
}

function append(el: Node, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function $<T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document): T {
  return root.querySelector(sel) as T;
}

let toastWrap: HTMLElement | null = null;
export function toast(msg: string, kind: 'info' | 'error' = 'info', ms = 2400): void {
  if (!toastWrap) {
    toastWrap = h('div.toast-wrap');
    document.body.appendChild(toastWrap);
  }
  const el = h(`div.toast${kind === 'error' ? '.error' : ''}`, msg);
  toastWrap.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/** Simple modal; resolves when closed. `build` receives a close function. */
export function modal(title: string, build: (close: () => void) => { body: Node; footer?: Node[] }): Promise<void> {
  return new Promise((resolve) => {
    const veil = h('div.modal-veil');
    const close = () => {
      veil.remove();
      window.removeEventListener('keydown', onKey);
      offBack();
      resolve();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    const offBack = onBack(() => (close(), true));
    const { body, footer } = build(close);
    veil.appendChild(
      h('div.modal.panel', h('header', h('b', title), h('button.btn.sm.ghost', { onclick: close }, '✕')), h('div.body', body), footer ? h('footer', footer) : null),
    );
    veil.addEventListener('pointerdown', (e) => e.target === veil && close());
    window.addEventListener('keydown', onKey);
    document.body.appendChild(veil);
  });
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
