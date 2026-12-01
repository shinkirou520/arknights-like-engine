export const STAT_KEYS = [
  'maxHp',
  'atk',
  'def',
  'res',
  /** Attack speed, base 100. Effective interval = attackInterval * 100 / aspd. */
  'aspd',
  'attackInterval',
  /** Movement speed (enemies), tiles per second. */
  'speed',
  'blockCount',
  'targetCount',
  /** SP gained per second for auto-recovery skills. */
  'spRegen',
  /** HP restored per second. */
  'hpRegen',
  /** Hits per attack (base 1). */
  'hits',
  /** Chance (0–1) to evade physical and arts attacks. */
  'dodge',
  /** Fraction of attack damage dealt returned as HP. */
  'lifesteal',
  /** Ranged enemies prefer the operator with the highest taunt. */
  'taunt',
  /** Multiplier on damage received (base 1; 1.2 = fragile). */
  'damageTaken',
  /** Chance (0–1) for an attack to crit. */
  'critRate',
  /** Crit ATK multiplier (base 1.6). */
  'critDamage',
] as const;
export type StatKey = (typeof STAT_KEYS)[number];

export type ModMode = 'add' | 'pct' | 'mul';

export interface Modifier {
  stat: StatKey;
  mode: ModMode;
  value: number;
  /** Groups modifiers so a skill can remove everything it applied. */
  source: string;
  /** Seconds left; Infinity = until removed by source. */
  remaining: number;
}

const DEFAULTS: Partial<Record<StatKey, number>> = {
  aspd: 100,
  spRegen: 1,
  hits: 1,
  damageTaken: 1,
  critDamage: 1.6,
};

/** Stat key → slot in the base / cache arrays. */
const INDEX = Object.fromEntries(STAT_KEYS.map((k, i) => [k, i])) as Record<StatKey, number>;

/**
 * Base stats plus stacking modifiers: (base + Σadd) × (1 + Σpct) × Πmul.
 * Values are cached per stat in a flat array (NaN = stale), since every attack, move and
 * targeting decision reads several stats each tick.
 */
export class Stats {
  private mods: Modifier[] = [];
  private readonly base: Float64Array;
  private readonly cache: Float64Array;
  /** Modifiers with a finite duration; `tick` is free while this is 0. */
  private timed = 0;

  constructor(base: Record<StatKey, number>) {
    this.base = new Float64Array(STAT_KEYS.length);
    for (let i = 0; i < STAT_KEYS.length; i++) this.base[i] = base[STAT_KEYS[i]];
    this.cache = new Float64Array(STAT_KEYS.length).fill(NaN);
  }

  get(key: StatKey): number {
    const i = INDEX[key];
    const cached = this.cache[i];
    if (cached === cached) return cached;
    let add = 0;
    let pct = 0;
    let mul = 1;
    for (const m of this.mods) {
      if (m.stat !== key) continue;
      if (m.mode === 'add') add += m.value;
      else if (m.mode === 'pct') pct += m.value;
      else mul *= m.value;
    }
    const v = (this.base[i] + add) * Math.max(0, 1 + pct) * mul;
    this.cache[i] = v;
    return v;
  }

  getBase(key: StatKey): number {
    return this.base[INDEX[key]];
  }

  /** Replace a base value (enemy phase changes). */
  setBase(key: StatKey, value: number): void {
    const i = INDEX[key];
    this.base[i] = value;
    this.cache[i] = NaN;
  }

  /**
   * Add a modifier. A modifier from the same source on the same stat and mode replaces the
   * old one (refreshing its duration) instead of stacking, so auras and repeated debuffs stay flat.
   */
  add(mod: Modifier): void {
    const i = this.mods.findIndex((m) => m.source === mod.source && m.stat === mod.stat && m.mode === mod.mode);
    if (i >= 0) {
      if (this.mods[i].remaining !== Infinity) this.timed--;
      this.mods[i] = mod;
    } else this.mods.push(mod);
    if (mod.remaining !== Infinity) this.timed++;
    this.cache[INDEX[mod.stat]] = NaN;
  }

  removeSource(source: string): void {
    let found = false;
    for (const m of this.mods) {
      if (m.source === source) {
        found = true;
        break;
      }
    }
    if (!found) return;
    this.mods = this.mods.filter((m) => m.source !== source);
    this.recount();
    this.cache.fill(NaN);
  }

  hasSource(source: string): boolean {
    return this.mods.some((m) => m.source === source);
  }

  /** Advance timed modifiers; returns true if any expired. */
  tick(dt: number): boolean {
    if (this.timed === 0) return false;
    let expired = false;
    for (const m of this.mods) {
      if (m.remaining === Infinity) continue;
      m.remaining -= dt;
      if (m.remaining <= 1e-9) expired = true;
    }
    if (expired) {
      this.mods = this.mods.filter((m) => m.remaining > 1e-9);
      this.recount();
      this.cache.fill(NaN);
    }
    return expired;
  }

  private recount(): void {
    let n = 0;
    for (const m of this.mods) if (m.remaining !== Infinity) n++;
    this.timed = n;
  }

  get modifiers(): readonly Modifier[] {
    return this.mods;
  }

  /** Is the stat currently above / below its base (for buff/debuff indicators)? */
  trend(key: StatKey): -1 | 0 | 1 {
    const d = this.get(key) - this.base[INDEX[key]];
    return d > 1e-6 ? 1 : d < -1e-6 ? -1 : 0;
  }

  /** Effective seconds between attacks after attack-speed modifiers. */
  attackCooldown(): number {
    const aspd = Math.min(600, Math.max(10, this.get('aspd')));
    return (this.get('attackInterval') * 100) / aspd;
  }
}

export function baseStats(partial: Partial<Record<StatKey, number>>): Record<StatKey, number> {
  const out = {} as Record<StatKey, number>;
  for (const k of STAT_KEYS) out[k] = partial[k] ?? DEFAULTS[k] ?? 0;
  return out;
}
