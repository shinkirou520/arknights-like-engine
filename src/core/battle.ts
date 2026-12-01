import type { AttackType, DamageType, Direction, EnemyDef, LevelDef, OperatorDef } from '../data/schema';
import { damageAgainst, enemiesInRangeOf, enemyTarget, operatorTargets } from './combat';
import { applyEffects } from './effects';
import type { BattleEvent } from './events';
import { Grid, type Cell } from './grid';
import { buildRoutePath, pathLength, type Waypoint } from './pathfinding';
import { Rng } from './rng';
import { activateSkill, endSkill, strikeSource, tickSkill } from './skills';
import { EnemyUnit, OperatorUnit, type Hook, type HookTrigger, type Projectile, type Unit } from './units';
import { WaveSpawner } from './waves';

export const TICK_RATE = 30;
export const DT = 1 / TICK_RATE;
/** Fraction of deploy cost refunded on retreat. */
export const RETREAT_REFUND = 0.5;

export interface BattleContent {
  operators: Map<string, OperatorDef>;
  enemies: Map<string, EnemyDef>;
}

export interface SquadMember {
  id: string;
  /** Index into the operator's `skills`. */
  skill?: number;
}

export interface BattleOptions {
  /** Operators brought into battle and their chosen skills; defaults to the level roster. */
  squad?: SquadMember[];
}

export interface DeploySlot {
  def: OperatorDef;
  skillIndex: number;
  unit: OperatorUnit | null;
  /** Seconds until redeployable. */
  cooldown: number;
}

export type BattleStatus = 'running' | 'won' | 'lost';

export const talentSource = (u: Unit) => `talent:${u.uid}`;
const NO_HOOKS: Hook[] = [];
const isTalentSource = (source: string) => source.startsWith('talent:');

export class Battle {
  readonly grid: Grid;
  readonly rng: Rng;
  readonly slots: DeploySlot[];
  operators: OperatorUnit[] = [];
  enemies: EnemyUnit[] = [];
  projectiles: Projectile[] = [];
  time = 0;
  tickCount = 0;
  cost: number;
  life: number;
  kills = 0;
  leaked = 0;
  status: BattleStatus = 'running';

  /**
   * Parsed effect parameters per spec object. Specs are immutable during a battle, so each one is
   * validated and defaulted once instead of on every hit, pulse and timer firing.
   */
  readonly effectCache = new WeakMap<object, { apply(ctx: unknown, params: unknown): void; params: unknown }>();

  private events: BattleEvent[] = [];
  private nextUid = 1;
  private readonly spawner: WaveSpawner;
  private readonly paths = new Map<string, Waypoint[]>();

  constructor(
    readonly level: LevelDef,
    readonly content: BattleContent,
    opts: BattleOptions = {},
  ) {
    this.grid = new Grid(level.tiles);
    this.rng = new Rng(level.seed);
    this.cost = level.initialCost;
    this.life = level.lifePoints;
    this.spawner = new WaveSpawner(level.waves);

    const members: SquadMember[] =
      opts.squad ?? (level.roster.length ? level.roster : [...content.operators.keys()]).map((id) => ({ id }));
    this.slots = members.map(({ id, skill }) => {
      const def = content.operators.get(id);
      if (!def) throw new Error(`level "${level.id}": unknown operator "${id}" in squad`);
      const skillIndex = Math.max(0, Math.min(def.skills.length - 1, skill ?? 0));
      return { def, skillIndex, unit: null, cooldown: 0 };
    });
    for (const w of level.waves) {
      if (!content.enemies.has(w.enemy)) throw new Error(`level "${level.id}": unknown enemy "${w.enemy}"`);
      this.pathFor(w.route, content.enemies.get(w.enemy)!.motion);
    }
  }

  // ---------------------------------------------------------------------------
  // Queries
  // ---------------------------------------------------------------------------

  get totalEnemies(): number {
    return this.spawner.total;
  }

  get spawnedEnemies(): number {
    return this.spawner.spawned;
  }

  get deployedCount(): number {
    let n = 0;
    for (const o of this.operators) if (o.alive) n++;
    return n;
  }

  /** Sandbox levels never end and never lose life; they exist for testing. */
  get sandbox(): boolean {
    return this.level.category === 'sandbox';
  }

  /** 3 stars = no life lost, 2 = won with losses; 0 while running or lost. */
  get stars(): number {
    if (this.status !== 'won') return 0;
    return this.life === this.level.lifePoints ? 3 : 2;
  }

  operatorAt(x: number, y: number): OperatorUnit | undefined {
    return this.operators.find((o) => o.alive && o.x === x && o.y === y);
  }

  unit(uid: number): Unit | undefined {
    return this.operators.find((o) => o.uid === uid) ?? this.enemies.find((e) => e.uid === uid);
  }

  enemiesInRange(op: OperatorUnit): EnemyUnit[] {
    return enemiesInRangeOf(op, this.enemies);
  }

  /** Waypoints an enemy with the given motion follows on a route (cached). */
  pathFor(routeId: string, motion: 'walk' | 'fly'): Waypoint[] {
    const route = this.level.routes.find((r) => r.id === routeId);
    if (!route) throw new Error(`level "${this.level.id}": unknown route "${routeId}"`);
    const m = motion === 'fly' || route.motion === 'fly' ? 'fly' : 'walk';
    const key = `${routeId}:${m}`;
    let path = this.paths.get(key);
    if (!path) {
      const r = buildRoutePath(this.grid, route.checkpoints, m);
      if ('error' in r) {
        const { from, to } = r.error;
        throw new Error(`route "${routeId}": no walkable path from (${from.x},${from.y}) to (${to.x},${to.y})`);
      }
      path = r.path;
      this.paths.set(key, path);
    }
    return path;
  }

  /** Why `operatorId` can't be deployed anywhere right now (cost, cooldown, limit…), or null. */
  canDeployIgnoringTile(operatorId: string): string | null {
    if (this.status !== 'running') return '战斗已结束';
    const slot = this.slots.find((s) => s.def.id === operatorId);
    if (!slot) return '该干员不在编队中';
    if (slot.unit) return '已部署';
    if (slot.cooldown > 0) return '再部署冷却中';
    if (Math.floor(this.cost + 1e-9) < slot.def.cost) return '费用不足';
    if (this.deployedCount >= this.level.deployLimit) return '已达部署上限';
    return null;
  }

  /** Why `operatorId` can't go on (x, y) right now, or null if it can. */
  canDeploy(operatorId: string, x: number, y: number): string | null {
    const reason = this.canDeployIgnoringTile(operatorId);
    if (reason) return reason;
    const slot = this.slots.find((s) => s.def.id === operatorId)!;
    if (this.grid.deployable(x, y) !== slot.def.position) return '该地块无法部署此干员';
    if (this.operatorAt(x, y)) return '该地块已有干员';
    return null;
  }

  // ---------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------

  deploy(operatorId: string, x: number, y: number, dir: Direction): OperatorUnit | null {
    if (this.canDeploy(operatorId, x, y)) return null;
    const slot = this.slots.find((s) => s.def.id === operatorId)!;
    const op = new OperatorUnit(this.nextUid++, slot.def, x, y, dir, slot.skillIndex);
    slot.unit = op;
    this.cost -= slot.def.cost;
    this.operators.push(op);
    this.emit({ type: 'deploy', uid: op.uid, operator: slot.def.id, x, y, dir });
    this.applyTalents(op);
    return op;
  }

  retreat(uid: number): boolean {
    const op = this.operators.find((o) => o.uid === uid && o.alive);
    if (!op || this.status !== 'running') return false;
    this.addCost(Math.floor(op.def.cost * RETREAT_REFUND), op);
    this.emit({ type: 'retreat', uid: op.uid, operator: op.def.id });
    this.removeOperator(op);
    return true;
  }

  activateSkill(uid: number): boolean {
    const op = this.operators.find((o) => o.uid === uid);
    if (!op || this.status !== 'running') return false;
    return activateSkill(this, op);
  }

  drainEvents(): BattleEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  // ---------------------------------------------------------------------------
  // Simulation
  // ---------------------------------------------------------------------------

  tick(): void {
    if (this.status !== 'running') return;
    this.time += DT;
    this.tickCount++;

    for (const entry of this.spawner.due(this.time)) this.spawnEnemy(entry.enemy, entry.route);

    this.cost = Math.min(this.level.maxCost, this.cost + this.level.costRegen * DT);
    for (const s of this.slots) if (s.cooldown > 0) s.cooldown = Math.max(0, s.cooldown - DT);

    let buffsChanged = false;
    for (const u of this.operators) if (u.alive && u.tickStatuses(DT)) buffsChanged = true;
    for (const u of this.enemies) if (u.alive && u.tickStatuses(DT)) buffsChanged = true;
    if (buffsChanged) this.refreshBlocks();
    for (const u of this.operators) if (u.alive) this.regen(u);
    for (const u of this.enemies) if (u.alive) this.regen(u);
    this.runTimers(this.operators);
    this.runTimers(this.enemies);

    for (const op of this.operators) if (op.alive) tickSkill(this, op, DT);

    for (const e of this.enemies) if (e.alive) this.moveEnemy(e);

    for (const op of this.operators) if (op.alive) this.operatorAttack(op);
    for (const e of this.enemies) if (e.alive) this.enemyAttack(e);
    this.updateProjectiles();

    this.cleanup();
    this.checkEnd();
  }

  /** Run until the battle ends or `maxSeconds` elapse. */
  runToEnd(maxSeconds = 3600, onTick?: (b: Battle) => void): BattleStatus {
    const maxTicks = Math.ceil(maxSeconds * TICK_RATE);
    while (this.status === 'running' && this.tickCount < maxTicks) {
      onTick?.(this);
      this.tick();
    }
    return this.status;
  }

  private regen(u: Unit): void {
    const regen = u.stats.get('hpRegen');
    if (regen > 0) this.heal(u, regen * DT, false);
    if (u.hp > u.maxHp) u.hp = u.maxHp;
  }

  private applyTalents(u: Unit): void {
    for (const t of u.def.talents) {
      applyEffects({ battle: this, caster: u, source: talentSource(u), depth: 0 }, t.effects);
    }
  }

  private runTimers(units: readonly Unit[]): void {
    // Unit lists only change in cleanup(), never while effects run, so no copies are needed.
    for (let i = 0, n = units.length; i < n; i++) {
      const u = units[i];
      if (!u.alive || !u.timers.length) continue;
      const frozen = u.side === 'enemy' && u.untargetable;
      // Effects may replace u.timers (source removal) or append to it; walk the list as it was.
      const list = u.timers;
      let expired = false;
      for (let j = 0, m = list.length; j < m; j++) {
        const t = list[j];
        t.remaining -= DT;
        if (t.remaining <= 1e-9) expired = true;
        // Silence shuts down talent abilities; transforming enemies pause everything.
        if (frozen || (isTalentSource(t.source) && u.hasStatus('silence'))) continue;
        t.acc += DT;
        while (t.acc >= t.interval - 1e-9 && u.alive) {
          t.acc -= t.interval;
          applyEffects({ battle: this, caster: u, source: t.source, depth: 0 }, t.effects);
        }
      }
      if (expired || u.timers !== list) u.timers = u.timers.filter((t) => t.remaining > 1e-9);
    }
  }

  // ---------------------------------------------------------------------------
  // Sandbox tools (testing only)
  // ---------------------------------------------------------------------------

  /** Spawn any registered enemy on a route right now (sandbox testing). */
  spawn(enemyId: string, routeId: string): boolean {
    if (!this.content.enemies.has(enemyId) || !this.level.routes.some((r) => r.id === routeId)) return false;
    this.spawnEnemy(enemyId, routeId);
    return true;
  }

  /** Every red gate (S tile) on the map, top to bottom, left to right. */
  spawnPoints(): Cell[] {
    const out: Cell[] = [];
    for (let y = 0; y < this.grid.height; y++) for (let x = 0; x < this.grid.width; x++) if (this.grid.tile(x, y) === 'S') out.push({ x, y });
    return out;
  }

  /**
   * Spawn an enemy at a red gate (sandbox testing). Walkers path-find to the nearest reachable
   * blue gate; flyers head straight for the nearest one.
   */
  spawnAt(enemyId: string, gate: Cell): boolean {
    const def = this.content.enemies.get(enemyId);
    if (!def || this.grid.tile(gate.x, gate.y) !== 'S') return false;
    const path = this.gatePath(gate, def.motion);
    if (!path) return false;
    const e = new EnemyUnit(this.nextUid++, def, path, `gate:${gate.x},${gate.y}`);
    this.enemies.push(e);
    this.emit({ type: 'spawn', uid: e.uid, enemy: def.id });
    this.applyTalents(e);
    return true;
  }

  private gatePath(gate: Cell, motion: 'walk' | 'fly'): Waypoint[] | null {
    const key = `gate:${gate.x},${gate.y}:${motion}`;
    const cached = this.paths.get(key);
    if (cached) return cached;
    const goals: Cell[] = [];
    for (let y = 0; y < this.grid.height; y++) for (let x = 0; x < this.grid.width; x++) if (this.grid.tile(x, y) === 'G') goals.push({ x, y });
    let best: Waypoint[] | null = null;
    let bestLen = Infinity;
    for (const g of goals) {
      const r = buildRoutePath(this.grid, [{ ...gate, wait: 0 }, { ...g, wait: 0 }], motion);
      if (!('path' in r)) continue;
      const len = pathLength(r.path);
      if (len < bestLen) {
        best = r.path;
        bestLen = len;
      }
    }
    if (best) this.paths.set(key, best);
    return best;
  }

  refillCost(): void {
    this.cost = this.level.maxCost;
  }

  resetCooldowns(): void {
    for (const s of this.slots) s.cooldown = 0;
    for (const op of this.operators) if (op.skill && !op.skillActive) op.sp = op.skill.spCost;
  }

  /** Remove every enemy on the field without counting kills. */
  clearEnemies(): void {
    for (const e of this.enemies) {
      e.alive = false;
      this.unblock(e);
    }
    this.enemies = [];
    this.projectiles = this.projectiles.filter((p) => p.target.side !== 'enemy');
  }

  private spawnEnemy(enemyId: string, routeId: string): void {
    const def = this.content.enemies.get(enemyId)!;
    const e = new EnemyUnit(this.nextUid++, def, this.pathFor(routeId, def.motion), routeId);
    this.enemies.push(e);
    this.emit({ type: 'spawn', uid: e.uid, enemy: def.id });
    this.applyTalents(e);
  }

  private moveEnemy(e: EnemyUnit): void {
    e.prevX = e.x;
    e.prevY = e.y;
    if (e.transition > 0) {
      e.transition = Math.max(0, e.transition - DT);
      return;
    }
    if (e.blockedBy) return;
    const held = e.hasStatus('stun') || e.hasStatus('root');
    if (held) {
      // Frozen in place.
    } else if (e.waitRemaining > 0) {
      e.waitRemaining -= DT;
    } else if (!(e.def.stopToAttack && enemyTarget(e, this.operators))) {
      let budget = Math.max(0, e.stats.get('speed')) * DT;
      while (budget > 1e-12 && e.next < e.path.length) {
        const wp = e.path[e.next];
        const dx = wp.x - e.x;
        const dy = wp.y - e.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist <= budget) {
          e.x = wp.x;
          e.y = wp.y;
          budget -= dist;
          e.next++;
          if (wp.wait > 0) {
            e.waitRemaining = wp.wait;
            break;
          }
        } else {
          e.x += (dx / dist) * budget;
          e.y += (dy / dist) * budget;
          budget = 0;
        }
      }
      if (e.next >= e.path.length) {
        this.leak(e);
        return;
      }
    }
    this.tryBlock(e);
  }

  private tryBlock(e: EnemyUnit): void {
    if (e.flying || e.blockedBy || e.def.unblockable) return;
    const reach = 0.5 + e.def.radius * 0.5;
    for (const op of this.operators) {
      if (!op.alive) continue;
      if (Math.max(Math.abs(e.x - op.px), Math.abs(e.y - op.py)) >= reach) continue;
      // Operators without block capacity never block; blockCost 0 enemies are blocked without taking a slot.
      const cap = op.blockCapacity();
      if (cap <= 0 || op.blockUsed() + e.def.blockCost > cap) continue;
      e.blockedBy = op;
      op.blocked.push(e);
      return;
    }
  }

  unblock(e: EnemyUnit): void {
    const b = e.blockedBy;
    if (!b) return;
    const i = b.blocked.indexOf(e);
    if (i >= 0) b.blocked.splice(i, 1);
    e.blockedBy = null;
  }

  /** Release enemies beyond a blocker's (possibly reduced) capacity, most recently blocked first. */
  refreshBlocks(): void {
    for (const op of this.operators) {
      while (op.blocked.length && (op.blockUsed() > op.blockCapacity() || op.blockCapacity() <= 0)) {
        op.blocked.pop()!.blockedBy = null;
      }
    }
  }

  private leak(e: EnemyUnit): void {
    e.alive = false;
    this.leaked++;
    if (!this.sandbox) this.life = Math.max(0, this.life - e.def.lifeDamage);
    this.emit({ type: 'leak', uid: e.uid, lifeDamage: e.def.lifeDamage, x: e.x, y: e.y });
  }

  private operatorAttack(op: OperatorUnit): void {
    op.cooldown -= DT;
    if (op.cooldown > 0) return;
    if (op.hasStatus('stun')) {
      op.cooldown = 0;
      return;
    }
    const targets = operatorTargets(op, this.enemies, this.operators);
    if (!targets.length) {
      op.cooldown = 0;
      return;
    }
    const skill = op.skill;
    const strike = !!skill?.strike && op.skillReady && !op.hasStatus('silence');
    if (strike) {
      op.sp = 0;
      this.emit({ type: 'skillStart', uid: op.uid, skill: skill!.name, x: op.px, y: op.py });
      applyEffects({ battle: this, caster: op, target: targets[0], source: strikeSource(op), depth: 0 }, skill!.effects);
    }
    this.attack(op, targets, op.attackType, op.def.projectileSpeed);
    if (strike) this.removeSource(strikeSource(op));
    else if (skill?.spType === 'offensive' && !op.skillActive) op.sp = Math.min(skill.spCost, op.sp + 1);
    op.cooldown += op.stats.attackCooldown();
  }

  private enemyAttack(e: EnemyUnit): void {
    e.cooldown -= DT;
    if (e.cooldown > 0) return;
    const t = e.hasStatus('stun') || e.untargetable || e.stats.get('atk') <= 0 ? null : enemyTarget(e, this.operators);
    if (!t) {
      e.cooldown = 0;
      return;
    }
    this.attack(e, [t], e.def.attackType, e.def.projectileSpeed);
    e.cooldown += e.stats.attackCooldown();
  }

  /** One attack action: every target takes `hits` hits, each rolling crit separately. */
  private attack(from: Unit, targets: Unit[], kind: AttackType, speed?: number): void {
    const baseAtk = from.stats.get('atk');
    const hits = Math.max(1, Math.round(from.stats.get('hits')));
    const hooks = this.hooksOf(from, 'hit');
    const critRate = from.stats.get('critRate');
    for (const to of targets) {
      for (let i = 0; i < hits; i++) {
        const crit = kind !== 'heal' && critRate > 0 && this.rng.next() < critRate;
        const atk = crit ? baseAtk * from.stats.get('critDamage') : baseAtk;
        this.emit({
          type: 'attack',
          from: from.uid,
          to: to.uid,
          kind,
          projectile: !!speed,
          fromX: from.px,
          fromY: from.py,
          toX: to.px,
          toY: to.py,
        });
        if (speed) {
          // Stagger multi-hit volleys slightly so they read as separate shots.
          const x = from.px - (to.px - from.px) * i * 0.05;
          const y = from.py - (to.py - from.py) * i * 0.05;
          this.projectiles.push({
            id: this.nextUid++,
            x,
            y,
            prevX: x,
            prevY: y,
            speed,
            from,
            target: to,
            atk,
            kind,
            crit,
            hooks,
            done: false,
          });
        } else {
          this.resolveHit(from, to, atk, kind, crit, hooks);
        }
      }
    }
  }

  private resolveHit(from: Unit, to: Unit, atk: number, kind: AttackType, crit: boolean, hooks: Hook[]): void {
    if (!to.alive) return;
    if (kind === 'heal') {
      this.heal(to, atk, true, from);
      this.fireHooks(from, hooks, to, 0);
      return;
    }
    if (kind !== 'true' && this.rng.next() < to.stats.get('dodge')) {
      this.emit({ type: 'dodge', uid: to.uid, x: to.px, y: to.py });
      return;
    }
    const dealt = this.dealDamage(from, to, atk, kind, { attack: true, crit, depth: 0 });
    const lifesteal = from.stats.get('lifesteal');
    if (lifesteal > 0 && from.alive) this.heal(from, dealt * lifesteal, true, from);
    this.fireHooks(from, hooks, to, 0);
  }

  private updateProjectiles(): void {
    for (const p of this.projectiles) {
      p.prevX = p.x;
      p.prevY = p.y;
      if (!p.target.alive) {
        p.done = true;
        continue;
      }
      const dx = p.target.px - p.x;
      const dy = p.target.py - p.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const step = p.speed * DT;
      if (dist <= step) {
        p.x = p.target.px;
        p.y = p.target.py;
        p.done = true;
        this.resolveHit(p.from, p.target, p.atk, p.kind, p.crit, p.hooks);
      } else {
        p.x += (dx / dist) * step;
        p.y += (dy / dist) * step;
      }
    }
  }

  private fireHooks(owner: Unit, hooks: Hook[], target: Unit | undefined, depth: number): void {
    const silenced = owner.alive && owner.hasStatus('silence');
    for (const h of hooks) {
      if (silenced && isTalentSource(h.source)) continue;
      if (h.chance < 1 && this.rng.next() >= h.chance) continue;
      applyEffects({ battle: this, caster: owner, target, source: h.source, depth: depth + 1 }, h.effects);
    }
  }

  private hooksOf(u: Unit, trigger: HookTrigger): Hook[] {
    if (!u.hooks.length) return NO_HOOKS;
    return u.hooks.filter((h) => h.trigger === trigger);
  }

  /**
   * Apply damage (after DEF/RES, damage-taken and shields). Returns HP actually lost.
   * `attack` marks normal attacks: they trigger onHurt hooks and defensive SP.
   */
  dealDamage(
    from: Unit,
    to: Unit,
    atk: number,
    kind: DamageType,
    opts: { attack?: boolean; crit?: boolean; depth?: number } = {},
  ): number {
    if (!to.alive || (to.side === 'enemy' && to.untargetable)) return 0;
    let amount = damageAgainst(atk, kind, to);
    if (to.shields.length) {
      let absorbed = 0;
      for (const s of to.shields) {
        const take = Math.min(s.amount, amount - absorbed);
        s.amount -= take;
        absorbed += take;
        if (absorbed >= amount) break;
      }
      to.shields = to.shields.filter((s) => s.amount > 1e-9);
      if (absorbed > 0) this.emit({ type: 'absorb', uid: to.uid, amount: absorbed, x: to.px, y: to.py });
      amount -= absorbed;
    }
    const dealt = Math.min(amount, to.hp);
    to.hp -= amount;
    if (amount > 0 || !to.shields.length) {
      this.emit({ type: 'damage', uid: to.uid, from: from.uid, amount, kind, crit: !!opts.crit, x: to.px, y: to.py });
    }
    const depth = opts.depth ?? 0;
    if (opts.attack) {
      if (to.side === 'operator') {
        const skill = to.skill;
        if (skill?.spType === 'defensive' && !to.skillActive) to.sp = Math.min(skill.spCost, to.sp + 1);
      }
      this.fireHooks(to, this.hooksOf(to, 'hurt'), from, depth);
    }
    if (to.side === 'enemy' && to.phase < to.baseDef.phases.length) {
      const next = to.baseDef.phases[to.phase];
      const lethal = to.hp <= 1e-9;
      if (lethal || (next.trigger === 'hp' && to.hp / to.maxHp <= next.hpBelow + 1e-9)) {
        this.enterPhase(to, lethal);
        return dealt;
      }
    }
    if (to.hp <= 1e-9 && to.alive) {
      to.hp = 0;
      to.alive = false;
      if (to.side === 'enemy') this.kills++;
      this.emit({ type: 'death', uid: to.uid, side: to.side, x: to.px, y: to.py });
      this.fireHooks(from, this.hooksOf(from, 'kill'), to, depth);
      this.fireHooks(to, this.hooksOf(to, 'death'), undefined, depth);
    }
    return dealt;
  }

  /**
   * Switch a multi-phase enemy to its next phase: swap stats/looks/talents, refill or keep HP,
   * clear statuses and shields, then run the phase's entry effects after a short invulnerable pause.
   */
  private enterPhase(e: EnemyUnit, lethal: boolean): void {
    const p = e.baseDef.phases[e.phase];
    this.removeSource(talentSource(e));
    const prev = e.def;
    e.def = {
      ...prev,
      hp: p.hp ?? prev.hp,
      atk: p.atk ?? prev.atk,
      def: p.def ?? prev.def,
      res: p.res ?? prev.res,
      attackInterval: p.attackInterval ?? prev.attackInterval,
      attackType: p.attackType ?? prev.attackType,
      speed: p.speed ?? prev.speed,
      range: p.range ?? prev.range,
      stopToAttack: p.stopToAttack ?? prev.stopToAttack,
      projectileSpeed: p.projectileSpeed ?? prev.projectileSpeed,
      icon: p.icon ?? prev.icon,
      color: p.color ?? prev.color,
      immunities: p.immunities ?? prev.immunities,
      talents: p.talents ?? prev.talents,
    };
    e.phase++;
    const ratio = Math.max(0, e.hp) / e.maxHp;
    const st = e.stats;
    st.setBase('maxHp', e.def.hp);
    st.setBase('atk', e.def.atk);
    st.setBase('def', e.def.def);
    st.setBase('res', e.def.res);
    st.setBase('attackInterval', e.def.attackInterval);
    st.setBase('speed', e.def.speed);
    if (p.trigger === 'death') e.hp = e.maxHp;
    else e.hp = Math.max(1, (lethal ? p.hpBelow : ratio) * e.maxHp);
    e.statuses.clear();
    e.shields = [];
    e.cooldown = 0;
    e.transition = p.transition;
    this.emit({ type: 'phase', uid: e.uid, phase: e.phase + 1, total: e.phaseCount, name: p.name, x: e.x, y: e.y });
    this.applyTalents(e);
    if (p.effects.length) applyEffects({ battle: this, caster: e, source: `phase:${e.uid}`, depth: 0 }, p.effects);
  }

  heal(to: Unit, amount: number, emit = true, from?: Unit): void {
    if (!to.alive) return;
    const actual = Math.min(amount, to.maxHp - to.hp);
    if (actual <= 0) return;
    to.hp += actual;
    if (emit) this.emit({ type: 'heal', uid: to.uid, from: from?.uid, amount: actual, x: to.px, y: to.py });
  }

  addCost(amount: number, source: Unit): void {
    this.cost = Math.max(0, Math.min(this.level.maxCost, this.cost + amount));
    this.emit({ type: 'cost', uid: source.uid, amount, x: source.px, y: source.py });
  }

  /** Undo everything a source (skill activation, talent, strike…) applied to any unit. */
  removeSource(source: string): void {
    for (const u of this.operators) if (u.alive && u.removeSource(source)) u.recomputeRange();
    for (const u of this.enemies) if (u.alive) u.removeSource(source);
    this.refreshBlocks();
  }

  emit(e: BattleEvent): void {
    this.events.push(e);
  }

  private removeOperator(op: OperatorUnit): void {
    endSkill(this, op);
    this.removeSource(talentSource(op));
    op.alive = false;
    for (const e of op.blocked) e.blockedBy = null;
    op.blocked.length = 0;
    const slot = this.slots.find((s) => s.unit === op);
    if (slot) {
      slot.unit = null;
      slot.cooldown = op.def.redeployTime;
    }
    this.operators = this.operators.filter((o) => o !== op);
  }

  private cleanup(): void {
    if (this.operators.some((o) => !o.alive)) for (const op of this.operators.filter((o) => !o.alive)) this.removeOperator(op);
    if (this.enemies.some((e) => !e.alive)) {
      const dead = this.enemies.filter((e) => !e.alive);
      for (const e of dead) {
        this.unblock(e);
        if (e.def.talents.length) this.removeSource(talentSource(e));
      }
      this.enemies = this.enemies.filter((e) => e.alive);
    }
    if (this.projectiles.some((p) => p.done)) this.projectiles = this.projectiles.filter((p) => !p.done);
  }

  private checkEnd(): void {
    if (this.sandbox) return;
    if (this.life <= 0) this.status = 'lost';
    else if (this.spawner.done && this.enemies.length === 0) this.status = 'won';
    else return;
    this.emit({ type: 'end', result: this.status });
  }
}
