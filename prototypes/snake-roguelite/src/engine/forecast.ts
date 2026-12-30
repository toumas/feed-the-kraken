import { digest, type Meal, type Segment } from "./gut";

/** What one piece of food would pay on its way through a body, on open ground. */
export function forecast(body: readonly Segment[]): number {
  let meal: Meal = { at: 0, value: 1, pieces: 1 };
  body.forEach((organ, at) => {
    if (!organ || organ === "ghost") return;
    const plainBehind = body.slice(at).filter((s) => s === null).length;
    meal = digest(organ, meal, { plainBehind, wallsBeside: 0 });
  });
  return meal.value * meal.pieces;
}
