import type { AttackType, Direction, EffectSpec, EnemyDef, OperatorDef, SkillDef, Status } from '../data/schema';
import { cellKey, type Cell } from './grid';
import type { Waypoint } from './pathfinding';
import { parseRange, rangeCells } from './range';
import { baseStats, Stats } from './stats';

export type HookTrigger = 'hit' | 'kill' | 'hurt' | 'death';

/** Effects that run when something happens to / because of the unit that owns the hook. */
export interface Hook {
  source: string;
  trigger: HookTrigger;
  effects: EffectSpec[];
  chance: number;
  /** Seconds left; Infinity = until its source is removed. */
  remaining: number;
}

/** Effects repeated every `interval` seconds, owned (cast) by the unit carrying the timer. */
export interface Timer {
  source: string;
  interval: number;
  acc: number;
  effects: EffectSpec[];
  remaining: number;
}

export interface Shield {
  source: string;
  amount: number;
  max: number;
  remaining: number;
}

/** Non-numeric changes (range, attack type) that last as long as their source. */
export interface Override {
  source: string;
  range?: Cell[];
  attackType?: AttackType;
}

abstract class UnitBase {
  hp: number;
  alive = true;
  /** Seconds until the next attack is allowed. */
  cooldown = 0;
  readonly stats: Stats;
  readonly statuses = new Map<Status, number>();
  hooks: Hook[] = [];
  timers: Timer[] = [];
  shields: Shield[] = [];
  overrides: Override[] = [];

  constructor(
    readonly uid: number,
    stats: Stats,
  ) {
    this.stats = stats;
    this.hp = stats.get('maxHp');
  }

  abstract get px(): number;
  abstract get py(): number;

  get maxHp(): number {
    return this.stats.get('maxHp');
  }

  hasStatus(s: Status): boolean {
    return (this.statuses.get(s) ?? 0) > 0;
  }

  shieldTotal(): number {
    return this.shields.reduce((s, x) => s + x.amount, 0);
  }

  /** Last override wins. */
  override<K extends 'range' | 'attackType'>(key: K): Override[K] | undefined {
    for (let i = this.overrides.length - 1; i >= 0; i--) {
      const v = this.overrides[i][key];
      if (v !== undefined) return v;
    }
    return undefined;
  }

  /** Remove everything a source applied to this unit. Returns true if the range changed. */
  removeSource(source: string): boolean {
    this.stats.removeSource(source);
    this.hooks = this.hooks.filter((h) => h.source !== source);
    this.timers = this.timers.filter((t) => t.source !== source);
    this.shields = this.shields.filter((s) => s.source !== source);
    const hadRange = this.overrides.some((o) => o.source === source && o.range);
    this.overrides = this.overrides.filter((o) => o.source !== source);
    return hadRange;
  }

  /** Count down statuses, shields and hooks; returns true if any stat modifier expired. */
  tickStatuses(dt: number): boolean {
    if (this.statuses.size) {
      for (const [s, left] of this.statuses) {
        if (left - dt <= 1e-9) this.statuses.delete(s);
        else this.statuses.set(s, left - dt);
      }
    }
    // Only rebuild the arrays when something actually ran out (most ticks nothing does).
    if (this.shields.length) {
      let gone = false;
      for (const s of this.shields) {
        s.remaining -= dt;
        if (s.remaining <= 1e-9 || s.amount <= 1e-9) gone = true;
      }
      if (gone) this.shields = this.shields.filter((s) => s.remaining > 1e-9 && s.amount > 1e-9);
    }
    if (this.hooks.length) {
      let gone = false;
      for (const h of this.hooks) {
        h.remaining -= dt;
        if (h.remaining <= 1e-9) gone = true;
      }
      if (gone) this.hooks = this.hooks.filter((h) => h.remaining > 1e-9);
    }
    return this.stats.tick(dt);
  }
}

export class OperatorUnit extends UnitBase {
  readonly side = 'operator' as const;
  sp: number;
  skillActive = false;
  skillRemaining = 0;
  /** Total length of the running activation (for UI bars). */
  skillDuration = 0;
  readonly blocked: EnemyUnit[] = [];
  readonly skill: SkillDef | undefined;
  private readonly baseRange: Cell[];
  cells: Cell[] = [];
  private cellSet = new Set<number>();

  constructor(
    uid: number,
    readonly def: OperatorDef,
    readonly x: number,
    readonly y: number,
    readonly dir: Direction,
    readonly skillIndex = 0,
  ) {
    super(
      uid,
      new Stats(
        baseStats({
          maxHp: def.hp,
          atk: def.atk,
          def: def.def,
          res: def.res,
          attackInterval: def.attackInterval,
          blockCount: def.blockCount,
          targetCount: def.targetCount,
        }),
      ),
    );
    this.skill = def.skills[skillIndex] ?? def.skills[0];
    this.sp = this.skill?.initialSp ?? 0;
    this.baseRange = parseRange(def.range);
    this.recomputeRange();
  }

  get px(): number {
    return this.x + 0.5;
  }

  get py(): number {
    return this.y + 0.5;
  }

  get attackType(): AttackType {
    return this.override('attackType') ?? this.def.attackType;
  }

  recomputeRange(): void {
    this.cells = rangeCells(this.override('range') ?? this.baseRange, { x: this.x, y: this.y }, this.dir);
    this.cellSet = new Set(this.cells.map((c) => cellKey(c.x, c.y)));
  }

  inRange(tx: number, ty: number): boolean {
    return this.cellSet.has(cellKey(tx, ty));
  }

  blockCapacity(): number {
    return Math.max(0, Math.round(this.stats.get('blockCount')));
  }

  blockUsed(): number {
    let n = 0;
    for (const e of this.blocked) n += e.def.blockCost;
    return n;
  }

  get skillReady(): boolean {
    const s = this.skill;
    return !!s && !this.skillActive && this.sp >= s.spCost - 1e-9;
  }
}

export class EnemyUnit extends UnitBase {
  readonly side = 'enemy' as const;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  /** Index of the waypoint currently being walked towards. */
  next = 1;
  waitRemaining: number;
  blockedBy: OperatorUnit | null = null;
  /** Current definition; changes when a multi-phase enemy enters a new phase. */
  def: EnemyDef;
  /** 0 = base phase, n = def.phases[n - 1]. */
  phase = 0;
  /** Seconds left of a phase transition (untargetable, invulnerable, motionless). */
  transition = 0;
  /** suffix[i] = path distance from waypoint i to the goal. */
  private readonly suffix: number[];

  constructor(
    uid: number,
    readonly baseDef: EnemyDef,
    readonly path: Waypoint[],
    readonly routeId: string,
  ) {
    const def = baseDef;
    super(
      uid,
      new Stats(
        baseStats({
          maxHp: def.hp,
          atk: def.atk,
          def: def.def,
          res: def.res,
          attackInterval: def.attackInterval,
          speed: def.speed,
        }),
      ),
    );
    this.def = baseDef;
    this.x = this.prevX = path[0].x;
    this.y = this.prevY = path[0].y;
    this.waitRemaining = path[0].wait;
    this.suffix = new Array(path.length).fill(0);
    for (let i = path.length - 2; i >= 0; i--) {
      this.suffix[i] = this.suffix[i + 1] + Math.hypot(path[i + 1].x - path[i].x, path[i + 1].y - path[i].y);
    }
  }

  get px(): number {
    return this.x;
  }

  get py(): number {
    return this.y;
  }

  get flying(): boolean {
    return this.def.motion === 'fly';
  }

  get tileX(): number {
    return Math.floor(this.x);
  }

  get tileY(): number {
    return Math.floor(this.y);
  }

  immune(s: Status | 'slow'): boolean {
    return this.def.immunities.includes(s);
  }

  /** Mid-transformation: cannot be targeted, damaged or affected. */
  get untargetable(): boolean {
    return this.transition > 0;
  }

  /** Total phases including the base one. */
  get phaseCount(): number {
    return this.baseDef.phases.length + 1;
  }

  /** Remaining path distance to the goal; lower = more dangerous. */
  remainingDistance(): number {
    if (this.next >= this.path.length) return 0;
    const wp = this.path[this.next];
    const dx = wp.x - this.x;
    const dy = wp.y - this.y;
    return Math.sqrt(dx * dx + dy * dy) + this.suffix[this.next];
  }

  /** Move back along the path (towards the spawn). Returns the distance actually moved. */
  pushBack(distance: number): number {
    let left = distance;
    while (left > 1e-9 && this.next > 0) {
      const prev = this.path[this.next - 1];
      const d = Math.hypot(prev.x - this.x, prev.y - this.y);
      if (d <= left) {
        this.x = prev.x;
        this.y = prev.y;
        left -= d;
        if (this.next === 1) break;
        this.next--;
      } else {
        this.x += ((prev.x - this.x) / d) * left;
        this.y += ((prev.y - this.y) / d) * left;
        left = 0;
      }
    }
    return distance - left;
  }

  /** Move forward along the path (towards the goal), never past the last waypoint. */
  pullForward(distance: number): number {
    let left = distance;
    while (left > 1e-9 && this.next < this.path.length) {
      const wp = this.path[this.next];
      const d = Math.hypot(wp.x - this.x, wp.y - this.y);
      if (d <= left) {
        this.x = wp.x;
        this.y = wp.y;
        left -= d;
        if (this.next === this.path.length - 1) break;
        this.next++;
      } else {
        this.x += ((wp.x - this.x) / d) * left;
        this.y += ((wp.y - this.y) / d) * left;
        left = 0;
      }
    }
    return distance - left;
  }
}

export type Unit = OperatorUnit | EnemyUnit;

export interface Projectile {
  id: number;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  speed: number;
  from: Unit;
  target: Unit;
  /** Attack snapshot taken at fire time. */
  atk: number;
  kind: AttackType;
  crit: boolean;
  /** On-hit hooks captured at fire time (strike effects are gone by the time it lands). */
  hooks: Hook[];
  done: boolean;
}
