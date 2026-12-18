/**
 * Deterministic 32-bit seeded PRNG (Mulberry32).
 * Pure math — safe for headless simulation and multiplayer seed sync.
 */
export class Mulberry32 {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** Returns a float in [0, 1). */
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns an integer in [min, max] inclusive. */
  nextInt(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** Returns a float in [min, max). */
  nextRange(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Derives an independent deterministic PRNG stream for a sub-system. */
  fork(salt: number): Mulberry32 {
    const mixed = (this.state ^ Math.imul(salt >>> 0, 0x9e3779b1)) >>> 0;
    return new Mulberry32(mixed);
  }
}

/** Deterministic spatial hash for chunk/block generation from worldSeed + grid coords. */
export function hashGridSeed(worldSeed: number, gx: number, gz: number): number {
  let h = worldSeed >>> 0;
  h ^= Math.imul(gx | 0, 0x27d4eb2d);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= Math.imul(gz | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
