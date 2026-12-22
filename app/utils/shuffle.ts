/** The items in a new, random order, every order equally likely. */
export function shuffle<T>(items: readonly T[]): T[] {
  const drawn = [...items];
  for (let last = drawn.length - 1; last > 0; last--) {
    const pick = Math.floor(Math.random() * (last + 1));
    [drawn[last], drawn[pick]] = [drawn[pick], drawn[last]];
  }
  return drawn;
}
