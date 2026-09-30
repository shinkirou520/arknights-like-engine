import type { WaveDef } from '../data/schema';

export interface SpawnEntry {
  time: number;
  enemy: string;
  route: string;
}

/** Flattens waves into individual timed spawns. */
export class WaveSpawner {
  private readonly queue: SpawnEntry[];
  private idx = 0;

  constructor(waves: WaveDef[]) {
    const out: (SpawnEntry & { order: number })[] = [];
    let order = 0;
    for (const w of waves) {
      for (let i = 0; i < w.count; i++) {
        out.push({ time: w.time + i * w.interval, enemy: w.enemy, route: w.route, order: order++ });
      }
    }
    out.sort((a, b) => a.time - b.time || a.order - b.order);
    this.queue = out;
  }

  /** Entries due at or before `time`. */
  due(time: number): SpawnEntry[] {
    const out: SpawnEntry[] = [];
    while (this.idx < this.queue.length && this.queue[this.idx].time <= time + 1e-9) {
      out.push(this.queue[this.idx++]);
    }
    return out;
  }

  get total(): number {
    return this.queue.length;
  }

  get spawned(): number {
    return this.idx;
  }

  get done(): boolean {
    return this.idx >= this.queue.length;
  }

  get lastSpawnTime(): number {
    return this.queue.length ? this.queue[this.queue.length - 1].time : 0;
  }
}
