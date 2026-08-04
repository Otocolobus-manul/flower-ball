/**
 * 稳定 PRNG。所有随机过程都从 hash(rootSeed, ...stage) 派生子 seed，
 * 串行与并行执行必须得到相同结果（02-algorithms.md §8.4）。
 */

/** xmur3 字符串散列，返回 32 位无符号整数 */
export function hashSeed(...parts: readonly (string | number)[]): number {
  const str = parts.map(String).join('');
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
}

export interface Rng {
  /** [0, 1) */
  next(): number;
  /** [lo, hi) */
  range(lo: number, hi: number): number;
  int(loInclusive: number, hiExclusive: number): number;
  pick<T>(items: readonly T[]): T;
}

/** mulberry32：小、快、可复现 */
export function makeRng(...seedParts: readonly (string | number)[]): Rng {
  let a = hashSeed(...seedParts);
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range: (lo, hi) => lo + next() * (hi - lo),
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo)),
    pick: (items) => items[Math.floor(next() * items.length)],
  };
}

/** 量化到指定步长，保证候选参数是可读、可复现的整齐值 */
export function quantize(value: number, step: number): number {
  return Math.round(value / step) * step;
}
