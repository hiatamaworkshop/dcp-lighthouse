/**
 * mulberry32, the one seeded PRNG of this repo: numbers in [0, 1), a separate
 * sequence per seed. Seeding is what lets a calibration figure be compared
 * across commits and an A/B fixture be rebuilt from its seed. A leaf module (it
 * imports nothing), so the mock stream generator can use it without loading the
 * calibration harness (C59).
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
