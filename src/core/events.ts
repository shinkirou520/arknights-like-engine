import type { AttackType, DamageType, Direction, Status } from '../data/schema';

export type BattleEvent =
  | { type: 'spawn'; uid: number; enemy: string }
  | { type: 'deploy'; uid: number; operator: string; x: number; y: number; dir: Direction }
  | { type: 'retreat'; uid: number; operator: string }
  | {
      type: 'attack';
      from: number;
      to: number;
      kind: AttackType;
      projectile: boolean;
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
    }
  | { type: 'damage'; uid: number; from: number; amount: number; kind: DamageType; crit: boolean; x: number; y: number }
  | { type: 'absorb'; uid: number; amount: number; x: number; y: number }
  | { type: 'dodge'; uid: number; x: number; y: number }
  | { type: 'heal'; uid: number; from?: number; amount: number; x: number; y: number }
  | { type: 'death'; uid: number; side: 'operator' | 'enemy'; x: number; y: number }
  | { type: 'leak'; uid: number; lifeDamage: number; x: number; y: number }
  | { type: 'skillStart'; uid: number; skill: string; x: number; y: number }
  | { type: 'skillEnd'; uid: number; skill: string }
  | { type: 'cost'; uid: number; amount: number; x: number; y: number }
  | { type: 'status'; uid: number; status: Status; x: number; y: number }
  | { type: 'shield'; uid: number; amount: number; x: number; y: number }
  | { type: 'chain'; fromX: number; fromY: number; toX: number; toY: number; kind: DamageType }
  | { type: 'displace'; uid: number; fromX: number; fromY: number; toX: number; toY: number }
  | { type: 'phase'; uid: number; phase: number; total: number; name: string; x: number; y: number }
  | { type: 'end'; result: 'won' | 'lost' };
