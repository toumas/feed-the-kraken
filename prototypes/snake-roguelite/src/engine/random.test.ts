import { expect, it } from "vitest";
import { pick } from "./random";

it("picks every choice about as often", () => {
  const counts = [0, 0, 0, 0];
  let seed = 42;
  for (let i = 0; i < 4000; i += 1) {
    const [choice, next] = pick(seed, [0, 1, 2, 3]);
    counts[choice] += 1;
    seed = next;
  }
  for (const count of counts) expect(Math.abs(count - 1000)).toBeLessThan(120);
});
