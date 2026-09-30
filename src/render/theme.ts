import type { AttackType, OperatorClass, TileChar } from '../data/schema';

export const THEME = {
  background: '#0d0e10',
  gridLine: 'rgba(255,255,255,0.06)',
  highlandTop: 'rgba(255,255,255,0.18)',
  highlandSide: 'rgba(0,0,0,0.35)',
  spawnStroke: '#ff4d57',
  goalStroke: '#3fa9f5',
  deployable: 'rgba(67, 209, 123, 0.20)',
  deployableStroke: 'rgba(67, 209, 123, 0.85)',
  range: 'rgba(255, 170, 40, 0.22)',
  rangeStroke: 'rgba(255, 190, 70, 0.85)',
  ring: 'rgba(255,255,255,0.35)',
  ringDim: 'rgba(255,255,255,0.45)',
  accent: '#ffd23f',
  operator: '#9aa4b0',
  operatorStroke: 'rgba(0,0,0,0.55)',
  operatorText: '#101214',
  enemy: '#c84040',
  enemyStroke: 'rgba(0,0,0,0.6)',
  shadow: 'rgba(0,0,0,0.45)',
  barBack: 'rgba(0,0,0,0.7)',
  hpOperator: '#5fe08a',
  hpEnemy: '#ff4d57',
  shield: '#bfe6ff',
  sp: '#8fd3ff',
  spReady: '#ffd23f',
  skillActive: '#ff9a3d',
};

export const TILE_COLOR: Record<TileChar, string> = {
  '.': '#40464f',
  '=': '#2a2d32',
  '^': '#636e7a',
  '#': '#1d2024',
  S: '#4a2528',
  G: '#1f2d42',
};

export const TILE_LABEL: Record<TileChar, string> = {
  '.': '地面（近战可部署）',
  '=': '道路（不可部署）',
  '^': '高台（远程可部署）',
  '#': '墙 / 障碍',
  S: '红门（出怪点）',
  G: '蓝门（防守点）',
};

export const KIND_COLOR: Record<AttackType, string> = {
  physical: '#ffb04a',
  arts: '#d58cff',
  true: '#ffffff',
  heal: '#7dff9b',
};

export const CLASS_GLYPH: Record<OperatorClass, string> = {
  vanguard: '先',
  guard: '近',
  defender: '重',
  sniper: '狙',
  caster: '术',
  medic: '医',
  supporter: '辅',
  specialist: '特',
};
