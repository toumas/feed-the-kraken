/**
 * Picks one of the choices at random, and returns the seed for the next pick.
 * There must be a choice. The seed travels with the game, so the same seed plays the same game.
 */
export function pick<T>(
  seed: number,
  choices: readonly T[],
): [choice: T, seed: number] {
  // Mulberry32.
  const next = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(next ^ (next >>> 15), next | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const fraction = ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  return [choices[Math.floor(fraction * choices.length)], next];
}
