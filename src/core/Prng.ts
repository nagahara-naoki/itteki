/**
 * Deterministic seedable PRNG (mulberry32 + xmur3 string seed hashing).
 * Zero external dependencies; identical output across browser and serverless runtimes.
 */

export function hashSeedString(seed: string): number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  const result = (h ^ (h >>> 16)) >>> 0;
  return result === 0 ? 0x6d2b79f5 : result;
}

export function formatDailySeed(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `DAILY-${y}${m}${d}`;
}

export function generateRandomSeedString(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = 'GLASS-';
  for (let i = 0; i < 6; i++) {
    const idx = Math.floor(Math.random() * chars.length);
    out += chars[idx];
  }
  return out;
}

export class Prng {
  private state: number;
  public readonly seedString: string;

  constructor(seed: string | number) {
    if (typeof seed === 'number') {
      this.seedString = String(seed >>> 0);
      this.state = (seed >>> 0) || 0x6d2b79f5;
    } else {
      this.seedString = seed;
      this.state = hashSeedString(seed);
    }
  }

  /**
   * mulberry32 generator returning float in [0, 1).
   */
  public next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    this.state = this.state >>> 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public nextInt(maxExclusive: number): number {
    if (maxExclusive <= 1) return 0;
    return Math.floor(this.next() * maxExclusive);
  }

  public nextRange(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  public shuffleInPlace<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = this.nextInt(i + 1);
      const tmp = items[i]!;
      items[i] = items[j]!;
      items[j] = tmp;
    }
    return items;
  }

  public getState(): number {
    return this.state >>> 0;
  }

  public setState(state: number): void {
    this.state = (state >>> 0) || 0x6d2b79f5;
  }
}
