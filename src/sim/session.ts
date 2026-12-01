import { Battle, DT, TICK_RATE, type BattleContent, type SquadMember } from '../core/battle';
import type { Cell } from '../core/grid';
import type { BattleEvent } from '../core/events';
import { describeStep, executeStep, normalizePlan, PlanFile, type PlanStep } from '../core/plan';
import type { Direction, LevelDef } from '../data/schema';

/** A plan step without its time: what the player issues now. */
export type Command = PlanStep extends infer S ? (S extends PlanStep ? Omit<S, 'time'> : never) : never;

/** Game-speed multipliers offered by the simulator. */
export const SPEEDS = [0.25, 0.5, 1, 2, 4, 8, 16] as const;
export type Speed = (typeof SPEEDS)[number];

/** Game speed while the player is choosing a tile / direction or inspecting a unit. */
export const SLOW_MOTION = 0.2;

/**
 * Upper bound on ticks simulated per `advance` call. A hitch (tab switch, GC) at 16× would
 * otherwise try to catch up hundreds of ticks in one frame and stall further ("spiral of death").
 */
const MAX_TICKS_PER_ADVANCE = 96;

export interface Tally {
  dmg: number;
  heal: number;
  taken: number;
}

/** A command on the timeline. `tick` = battle.tickCount when it ran (or is due). */
export interface TimelineEntry {
  tick: number;
  step: PlanStep;
  /** Scheduled by the player for later (staggered sandbox spawns): survives branching. */
  scheduled?: boolean;
}

export interface SessionOptions {
  squad?: SquadMember[];
  /** Notices for the player (replayed command failed, timeline branched…). */
  onNotice?: (msg: string, kind?: 'info' | 'error') => void;
}

/** Time (seconds) → the tick on which a plan step fires, matching `planRunner`. */
export const tickOf = (time: number) => Math.max(0, Math.ceil(time * TICK_RATE - 1e-6));
/** Tick → exported step time; floored so the step still fires on the same tick when re-imported. */
const timeOf = (tick: number) => Math.floor(tick * DT * 1000 + 1e-6) / 1000;

/**
 * Deterministic battle simulator session.
 *
 * Owns the battle, the fixed-step clock (speed, pause, single-step) and a timeline of every command
 * issued. Because the core simulation is deterministic for a given level, squad and command list,
 * any earlier moment can be restored by re-simulating from the start ("seek"), and the timeline
 * doubles as a replayable plan that the CLI (`npm run sim`) understands.
 *
 * Entries before `cursor` have run; entries after it are pending (a replay being watched after
 * seeking back, an imported plan, or staggered spawns). Issuing a new command while replay entries
 * are pending branches the timeline: the rest of the old future is dropped.
 */
export class SimSession {
  battle!: Battle;
  speed: Speed = 1;
  paused = false;
  /** Damage / healing / damage-taken per operator id since `statsStart`. */
  tally = new Map<string, Tally>();
  statsStart = 0;
  /** Furthest tick simulated on the current branch (timeline length). */
  horizon = 0;
  /** Bumped whenever the battle object is rebuilt (seek, restart, plan load). */
  generation = 0;

  private timeline: TimelineEntry[] = [];
  private cursor = 0;
  /** Events produced since the last `drainEvents` (ticks and commands), for effects and HUD. */
  private out: BattleEvent[] = [];
  private acc = 0;
  private squad: SquadMember[] | undefined;
  private uidToOp = new Map<number, string>();
  private readonly notice: (msg: string, kind?: 'info' | 'error') => void;

  constructor(
    readonly level: LevelDef,
    readonly content: BattleContent,
    opts: SessionOptions = {},
  ) {
    this.squad = opts.squad;
    this.notice = opts.onNotice ?? (() => {});
    this.rebuild();
  }

  // ---------------------------------------------------------------------------
  // Clock
  // ---------------------------------------------------------------------------

  get time(): number {
    return this.battle.time;
  }

  get tick(): number {
    return this.battle.tickCount;
  }

  /** Interpolation factor between the last two ticks, for smooth rendering. */
  get alpha(): number {
    return this.battle.status === 'running' ? Math.min(1, this.acc / DT) : 1;
  }

  /** Every command on the timeline; the first `executed` of them have run. */
  get entries(): readonly TimelineEntry[] {
    return this.timeline;
  }

  get executed(): number {
    return this.cursor;
  }

  /** Events since the last call: ticks simulated and commands issued (not those replayed by a seek). */
  drainEvents(): BattleEvent[] {
    const e = this.out;
    this.out = [];
    return e;
  }

  /** Whether a recorded future (after seeking back / importing) is being replayed. */
  get replaying(): boolean {
    for (let i = this.cursor; i < this.timeline.length; i++) if (!this.timeline[i].scheduled) return true;
    return false;
  }

  /**
   * Advance by `realSeconds` of wall-clock time; returns the number of ticks simulated.
   * `slow` applies bullet-time while the player is aiming or inspecting.
   */
  advance(realSeconds: number, slow = false): number {
    if (this.paused || this.battle.status !== 'running') {
      this.acc = 0;
      return 0;
    }
    this.acc += realSeconds * this.speed * (slow ? SLOW_MOTION : 1);
    let n = Math.floor(this.acc / DT + 1e-9);
    if (n > MAX_TICKS_PER_ADVANCE) {
      n = MAX_TICKS_PER_ADVANCE;
      this.acc = n * DT;
    }
    this.acc -= n * DT;
    if (this.acc < 0) this.acc = 0;
    return this.run(n);
  }

  /** Run exactly `n` ticks right now (single-stepping while paused). */
  step(n = 1): number {
    this.acc = 0;
    return this.run(n);
  }

  private run(n: number): number {
    const b = this.battle;
    const out = this.out;
    let i = 0;
    for (; i < n && b.status === 'running'; i++) {
      this.applyDue();
      b.tick();
      const ev = b.drainEvents();
      this.record(ev);
      for (const e of ev) out.push(e);
    }
    if (b.tickCount > this.horizon) this.horizon = b.tickCount;
    this.settle();
    return i;
  }

  /**
   * Run commands due at the current tick and collect their events, so a paused battle already
   * shows them (the next tick would run them first anyway: same order, same result).
   */
  private settle(): void {
    const b = this.battle;
    if (b.status !== 'running') return;
    this.applyDue();
    const ev = b.drainEvents();
    if (!ev.length) return;
    this.record(ev);
    for (const e of ev) this.out.push(e);
  }

  /** Run pending timeline entries that are due at the current tick. */
  private applyDue(): void {
    const b = this.battle;
    while (this.cursor < this.timeline.length && this.timeline[this.cursor].tick <= b.tickCount) {
      const entry = this.timeline[this.cursor];
      const r = executeStep(b, entry.step);
      if (r.kind === 'wait') {
        // Not possible yet (cost, cooldown, SP): retry next tick, holding back later commands too,
        // like the CLI runner. Entries move with it so the timeline stays ordered and a later
        // seek / export replays them on the tick they really ran.
        const next = b.tickCount + 1;
        for (let j = this.cursor; j < this.timeline.length && this.timeline[j].tick < next; j++) this.timeline[j].tick = next;
        break;
      }
      if (r.kind === 'failed') {
        this.notice(`${b.time.toFixed(1)}s 回放指令失败：${describeStep(entry.step, this.opName)}（${r.reason}）`, 'error');
        this.timeline.splice(this.cursor, 1);
        continue;
      }
      entry.tick = b.tickCount;
      this.cursor++;
    }
    // Events produced by commands are drained with the tick that follows.
  }

  private record(events: BattleEvent[]): void {
    for (const e of events) {
      if (e.type === 'deploy') this.uidToOp.set(e.uid, e.operator);
      else if (e.type === 'damage') {
        const src = this.tallyOf(e.from);
        if (src && !this.uidToOp.has(e.uid)) src.dmg += e.amount;
        const victim = this.tallyOf(e.uid);
        if (victim) victim.taken += e.amount;
      } else if (e.type === 'heal') {
        const src = this.tallyOf(e.from);
        if (src && this.uidToOp.has(e.uid)) src.heal += e.amount;
      }
    }
  }

  private tallyOf(uid: number | undefined): Tally | undefined {
    const id = uid !== undefined ? this.uidToOp.get(uid) : undefined;
    if (!id || this.battle.time < this.statsStart - 1e-9) return undefined;
    let r = this.tally.get(id);
    if (!r) this.tally.set(id, (r = { dmg: 0, heal: 0, taken: 0 }));
    return r;
  }

  resetStats(): void {
    this.tally = new Map();
    this.statsStart = this.battle.time;
  }

  // ---------------------------------------------------------------------------
  // Commands (validated, applied immediately, recorded on the timeline)
  // ---------------------------------------------------------------------------

  private opName = (id: string) => this.content.operators.get(id)?.name ?? id;

  /** Apply a player command now. Returns false (and records nothing) if it is not possible. */
  command(step: Command): boolean {
    const b = this.battle;
    if (b.status !== 'running') return false;
    const full = { ...step, time: timeOf(b.tickCount) } as PlanStep;
    if (executeStep(b, full).kind !== 'done') return false;
    this.branch();
    this.timeline.splice(this.cursor, 0, { tick: b.tickCount, step: full });
    this.cursor++;
    // Command effects (deploy talents, retreat refunds…) count and show immediately, not next tick.
    const ev = b.drainEvents();
    this.record(ev);
    for (const e of ev) this.out.push(e);
    return true;
  }

  deploy(operator: string, x: number, y: number, dir: Direction): boolean {
    return this.command({ action: 'deploy', operator, x, y, dir });
  }

  retreat(uid: number): boolean {
    const slot = this.battle.slots.find((s) => s.unit?.uid === uid);
    return !!slot && this.command({ action: 'retreat', operator: slot.def.id });
  }

  activateSkill(uid: number): boolean {
    const slot = this.battle.slots.find((s) => s.unit?.uid === uid);
    if (!slot?.unit?.skillReady) return false;
    return this.command({ action: 'skill', operator: slot.def.id });
  }

  /**
   * Spawn `count` of an enemy at each gate, staggered by `gap` seconds of game time
   * (sandbox). Later ones are scheduled on the timeline so pausing / seeking stays consistent.
   */
  spawn(enemy: string, gates: Cell[], count = 1, gap = 0.35): boolean {
    let ok = true;
    for (let i = 0; i < count; i++) {
      for (const g of gates) {
        const step = { action: 'spawn', enemy, gate: { x: g.x, y: g.y } } as const;
        if (i === 0) ok = this.command(step) && ok;
        else this.schedule(this.battle.tickCount + Math.round(i * gap * TICK_RATE), step);
      }
    }
    return ok;
  }

  private schedule(tick: number, step: Command): void {
    const entry: TimelineEntry = { tick, step: { ...step, time: timeOf(tick) } as PlanStep, scheduled: true };
    let i = this.timeline.length;
    while (i > this.cursor && this.timeline[i - 1].tick > tick) i--;
    this.timeline.splice(i, 0, entry);
  }

  /** A new command while a replay is pending drops the replayed future (keeps scheduled spawns). */
  private branch(): void {
    if (!this.replaying) return;
    const dropped = this.timeline.length - this.cursor;
    this.timeline = [...this.timeline.slice(0, this.cursor), ...this.timeline.slice(this.cursor).filter((e) => e.scheduled)];
    this.horizon = this.battle.tickCount;
    this.notice(`已从 ${this.battle.time.toFixed(1)}s 处分支，之后的 ${dropped} 条回放指令已丢弃`);
  }

  // ---------------------------------------------------------------------------
  // Timeline
  // ---------------------------------------------------------------------------

  /** Restart from zero, keeping the timeline as a replay script. */
  restart(keepTimeline = false): void {
    if (!keepTimeline) {
      this.timeline = [];
      this.horizon = 0;
    }
    for (const e of this.timeline) e.scheduled = false;
    this.cursor = 0;
    this.statsStart = 0;
    this.rebuild();
    this.settle();
  }

  /**
   * Jump to `tick`. Backwards = rebuild and re-simulate from the start (fast: the core runs
   * hundreds of thousands of ticks per second); forwards = simulate on from here. Commands after
   * the target stay on the timeline and replay as time passes.
   */
  seek(tick: number): void {
    const target = Math.max(0, Math.round(tick));
    if (target < this.battle.tickCount) {
      for (const e of this.timeline) e.scheduled = false;
      this.cursor = 0;
      this.rebuild();
    }
    while (this.battle.tickCount < target && this.battle.status === 'running') this.run(Math.min(600, target - this.battle.tickCount));
    this.settle();
    // Skipped-over events are history, not something to animate.
    this.out = [];
    this.acc = 0;
  }

  seekTime(seconds: number): void {
    this.seek(Math.round(seconds * TICK_RATE));
  }

  private rebuild(): void {
    this.battle = new Battle(this.level, this.content, { squad: this.squad });
    this.uidToOp = new Map();
    this.tally = new Map();
    this.out = [];
    this.acc = 0;
    this.generation++;
  }

  // ---------------------------------------------------------------------------
  // Plans
  // ---------------------------------------------------------------------------

  /** The timeline as a plan file (squad + every command, past and pending). */
  exportPlan(): { level: string; squad: SquadMember[]; steps: PlanStep[] } {
    return {
      level: this.level.id,
      squad: this.battle.slots.map((s) => ({ id: s.def.id, skill: s.skillIndex })),
      steps: this.timeline.map((e) => ({ ...e.step, time: timeOf(e.tick) })),
    };
  }

  /**
   * Load a plan (from a file or `exportPlan`) and restart with it as the replay script.
   * Throws with a readable message if the plan does not fit this level's content.
   */
  loadPlan(raw: unknown): void {
    const parsed = PlanFile.safeParse(raw);
    if (!parsed.success) throw new Error(`方案格式错误：${parsed.error.issues[0]?.path.join('.')} ${parsed.error.issues[0]?.message}`);
    const plan = normalizePlan(parsed.data as PlanFile);
    if (plan.level && plan.level !== this.level.id) this.notice(`该方案记录的关卡是「${plan.level}」，当前为「${this.level.id}」`, 'error');
    const squad = plan.squad ?? this.squad;
    for (const m of squad ?? []) if (!this.content.operators.has(m.id)) throw new Error(`方案中的干员「${m.id}」不存在`);
    const steps = [...plan.steps].sort((a, b) => a.time - b.time);
    // Validate the squad by building a battle before touching our state.
    new Battle(this.level, this.content, { squad });
    this.squad = squad;
    this.timeline = steps.map((step) => ({ tick: tickOf(step.time), step }));
    this.horizon = this.timeline.length ? this.timeline[this.timeline.length - 1].tick : 0;
    this.cursor = 0;
    this.statsStart = 0;
    this.rebuild();
    this.settle();
  }

  /** Current squad (with skill choices), as used for new battles. */
  get squadMembers(): SquadMember[] {
    return this.battle.slots.map((s) => ({ id: s.def.id, skill: s.skillIndex }));
  }
}
