import type { EnemyDef, OperatorClass, OperatorDef, SkillDef } from '../data/schema';
import { source } from '../data/source';

/** game-icons.net names (CC BY 3.0, Lorc, Delapouite & contributors). */
export const CLASS_ICON: Record<OperatorClass, string> = {
  vanguard: 'gi:checkered-flag',
  guard: 'gi:broadsword',
  defender: 'gi:shield',
  sniper: 'gi:crossbow',
  caster: 'gi:wizard-staff',
  medic: 'gi:health-normal',
  supporter: 'gi:magic-swirl',
  specialist: 'gi:ninja-mask',
};

export const CLASS_NAME: Record<OperatorClass, string> = {
  vanguard: '先锋',
  guard: '近卫',
  defender: '重装',
  sniper: '狙击',
  caster: '术师',
  medic: '医疗',
  supporter: '辅助',
  specialist: '特种',
};

export const CLASS_EN: Record<OperatorClass, string> = {
  vanguard: 'VANGUARD',
  guard: 'GUARD',
  defender: 'DEFENDER',
  sniper: 'SNIPER',
  caster: 'CASTER',
  medic: 'MEDIC',
  supporter: 'SUPPORTER',
  specialist: 'SPECIALIST',
};

export const RARITY_COLOR: Record<number, string> = {
  1: '#9aa3ad',
  2: '#cfe36b',
  3: '#4fb3ff',
  4: '#c7a5ff',
  5: '#ffd23f',
  6: '#ff8c1a',
};

export const STAT_ICON = {
  hp: 'gi:heart-plus',
  atk: 'gi:crossed-swords',
  def: 'gi:checked-shield',
  res: 'gi:magic-shield',
  block: 'gi:stop-sign',
  aspd: 'gi:stopwatch',
  cost: 'gi:cash',
  redeploy: 'gi:hourglass',
};

export const UI_ICON = {
  enemy: 'gi:skull-crossed-bones',
  life: 'gi:castle',
  pause: 'gi:pause-button',
  play: 'gi:play-button',
  retreat: 'gi:cancel',
  back: 'gi:return-arrow',
};

export function isGameIcon(ref: string): boolean {
  return ref.startsWith('gi:');
}

/** Resolve an icon reference to a URL; game-icons are tinted with `color`. */
export function iconUrl(ref: string, color = '#ffffff'): string {
  return isGameIcon(ref) ? source().iconUrl(ref.slice(3), color) : ref;
}

export const opIcon = (d: OperatorDef) => d.icon ?? CLASS_ICON[d.class];
export const opPortrait = (d: OperatorDef) => d.portrait ?? opIcon(d);
export const enemyIcon = (d: EnemyDef) => d.icon ?? 'gi:skull-crack';
export const skillIcon = (s: SkillDef) => s.icon ?? 'gi:sparkles';

export function imgEl(ref: string, color = '#ffffff', cls = ''): HTMLImageElement {
  const img = new Image();
  img.src = iconUrl(ref, color);
  img.alt = '';
  img.draggable = false;
  if (cls) img.className = cls;
  if (!isGameIcon(ref)) img.classList.add('photo');
  return img;
}

/**
 * Decoded images for canvas drawing. `get` returns null until loaded and calls `onReady`
 * listeners when anything finishes, so the renderer can rebuild cached sprites.
 */
class ImageCache {
  private map = new Map<string, HTMLImageElement | 'error'>();
  private listeners = new Set<() => void>();
  version = 0;

  get(url: string): HTMLImageElement | null {
    const hit = this.map.get(url);
    if (hit === 'error') return null;
    if (hit) return hit.complete && hit.naturalWidth > 0 ? hit : null;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      this.version++;
      for (const l of this.listeners) l();
    };
    img.onerror = () => this.map.set(url, 'error');
    img.src = url;
    this.map.set(url, img);
    return null;
  }

  onReady(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

export const images = new ImageCache();
