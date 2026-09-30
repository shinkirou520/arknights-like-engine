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

/** Base stats plus stacking modifiers: (base + Σadd) × (1 + Σpct) × Πmul. */
export class Stats {
  private mods: Modifier[] = [];
  private cache = new Map<StatKey, number>();

  constructor(private readonly base: Record<StatKey, number>) {}

  get(key: StatKey): number {
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    let add = 0;
    let pct = 0;
    let mul = 1;
    for (const m of this.mods) {
      if (m.stat !== key) continue;
      if (m.mode === 'add') add += m.value;
      else if (m.mode === 'pct') pct += m.value;
      else mul *= m.value;
    }
    const v = (this.base[key] + add) * Math.max(0, 1 + pct) * mul;
    this.cache.set(key, v);
    return v;
  }

  getBase(key: StatKey): number {
    return this.base[key];
  }

  /** Replace a base value (enemy phase changes). */
  setBase(key: StatKey, value: number): void {
    this.base[key] = value;
    this.cache.delete(key);
  }

  /**
   * Add a modifier. A modifier from the same source on the same stat and mode replaces the
   * old one (refreshing its duration) instead of stacking, so auras and repeated debuffs stay flat.
   */
  add(mod: Modifier): void {
    const i = this.mods.findIndex((m) => m.source === mod.source && m.stat === mod.stat && m.mode === mod.mode);
    if (i >= 0) this.mods[i] = mod;
    else this.mods.push(mod);
    this.cache.delete(mod.stat);
  }

  removeSource(source: string): void {
    const before = this.mods.length;
    this.mods = this.mods.filter((m) => m.source !== source);
    if (this.mods.length !== before) this.cache.clear();
  }

  hasSource(source: string): boolean {
    return this.mods.some((m) => m.source === source);
  }

  /** Advance timed modifiers; returns true if any expired. */
  tick(dt: number): boolean {
    let expired = false;
    for (const m of this.mods) {
      if (m.remaining === Infinity) continue;
      m.remaining -= dt;
      if (m.remaining <= 1e-9) expired = true;
    }
    if (expired) {
      this.mods = this.mods.filter((m) => m.remaining > 1e-9);
      this.cache.clear();
    }
    return expired;
  }

  get modifiers(): readonly Modifier[] {
    return this.mods;
  }

  /** Is the stat currently above / below its base (for buff/debuff indicators)? */
  trend(key: StatKey): -1 | 0 | 1 {
    const d = this.get(key) - this.base[key];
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
