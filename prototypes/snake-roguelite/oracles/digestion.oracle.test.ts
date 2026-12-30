/**
 * This oracle owns how the snake digests: what its organs make of the food it
 * eats, and when that food pays out. It is checked on the board and the events
 * that `advance(board, dir)` returns, and it owns `src/engine/gut.ts` and
 * `src/engine/snake.ts`.
 *
 * ```ts
 * advance(board, "right") // → food eaten here lies here until the tail has passed
 * // body: head, stomach, doubler, plain // → the food pays 6
 * // body: head, doubler, stomach, plain // → the food pays 4
 * // body: head, splitter, stomach, plain // → two halves pay 2.5 each, 5 in all
 * ```
 *
 * Why does the same gut pay more for the same food when the snake is longer?
 * Food takes one step per segment, and whatever it meets on the way counts
 * when it gets there. A Hoarder adds the plain segments behind it at that
 * moment, so food eaten a few steps earlier, which has paid out and grown the
 * tail by then, is worth something to the food that follows.
 *
 * Two parts decide it all. The trail is every cell the head has stood on: the
 * body lies on its newest end, and food stays on it where it was eaten. The
 * order is the body's own, from the head to the tail.
 *
 * For every food eaten, the food stays on its cell while the body slides over
 * it, one segment per step, and each organ acts on it once, from head to
 * tail: "Food stays on the cell where you ate it while your body slides over
 * it, one segment per step. Organs trigger in order". For every organ a food
 * meets, its worth changes as the README's table says. For every food, it
 * pays out on the step it leaves the tail, and adds one plain segment there:
 * "Each payout adds a plain segment at the tail." When these break, a player
 * cannot tell from the look of a gut what it will pay.
 *
 * The model keeps the trail and never moves the body or the food. It holds
 * food as a list of pieces, so a Splitter makes two of each, where the engine
 * keeps one worth and a count. The histories lay a snake of 3 to 19 segments
 * on a small board, with walls and food about, and move it at random. The
 * driver freezes each board before the step, so a step cannot write on it.
 *
 * Limits: the numbers in the table are for tuning. What a burst dissolves and
 * pays, and whether a Hoarder counts a segment that grows on the same step,
 * are readings that the README lists as open. Where food comes from is not
 * the snake's concern, and a step that would hurt the snake ends a history.
 */
import { type GeneratedHistories, oracleProperty } from "@tanstack/oracles";
import {
  agrees,
  arbitrary,
  changed,
  driver,
  type Frame,
  type History,
  type Plan,
  play,
  resolve,
} from "./trail";

const RULES =
  "README.md, The rules, approved by Tuomas Ukkola (GitHub toumas), 2026-12-30: ";

// --- Histories --------------------------------------------------------------

// A snake that crawls to the right along the top row, over food in its way.
const crawl = (body: History["body"], food: number[] = [4]): History => ({
  size: 10,
  head: [3, 1],
  lie: [],
  body,
  walls: [],
  food: food.map((x) => [x, 1]),
  moves: Array(6).fill("ahead"),
});
const cases: Record<string, History> = {
  stomach: crawl(["stomach", "doubler", null]),
  doubler: crawl(["doubler", "stomach", null]),
  splitter: crawl(["splitter", "stomach", null]),
  "split twice": crawl(["splitter", "splitter", "stomach"]),
  hoarder: crawl(["hoarder", "doubler", null]),
  gland: crawl(["gland", "doubler", null]),
  // Walls on every side of the food and one step farther out.
  burst: {
    ...crawl(["gland", "doubler", null]),
    walls: [
      [3, 0],
      [4, 0],
      [5, 0],
      [3, 2],
      [4, 2],
      [5, 2],
      [2, 0],
      [6, 0],
      [4, 3],
    ],
  },
  "two bursts": {
    ...crawl(["gland", "stomach", "gland"], [4, 6]),
    walls: [
      [5, 0],
      [7, 0],
    ],
  },
  "two meals": crawl(["stomach", "doubler", null], [4, 5]),
  payout: crawl([null, null]),
  // The first food pays out as the second one reaches the Hoarder.
  "growth in time": crawl(["hoarder", null], [4, 6]),
};
const histories: GeneratedHistories<History> = {
  arbitrary,
  runs: 150,
  fixedSeeds: [1212],
  bases: 1,
  states: Object.keys(cases),
  constructed: Object.entries(cases).map(([name, value]) => ({
    name,
    enters: [name],
    build: () => value,
  })),
};

function reached({ walls }: Plan, _: unknown, { frames }: Played) {
  const acts = frames.flatMap((frame) => frame.acts);
  const states = new Set<string>(acts.map(({ organ }) => organ));
  if (acts.some(({ pieces }) => pieces.length > 2)) states.add("split twice");
  let standing = walls.length;
  let bursts = 0;
  for (const frame of frames) {
    if (frame.walls.length < standing) bursts += 1;
    standing = frame.walls.length;
    if (frame.gut.length > 1) states.add("two meals");
    if (!frame.paid.length) continue;
    states.add("payout");
    if (frame.acts.some(({ organ }) => organ === "hoarder"))
      states.add("growth in time");
  }
  if (bursts) states.add("burst");
  if (bursts > 1) states.add("two bursts");
  return states;
}

// --- Laws -------------------------------------------------------------------

type Played = ReturnType<typeof play>;

oracleProperty<History, Played, Plan>({
  id: "order",
  owns: ["src/engine/snake.ts", "src/engine/gut.ts"],
  law: {
    statement:
      "For every food eaten, the food stays on its cell while the body slides over it, one segment per step, and each organ acts on it once, from head to tail.",
    authority: `${RULES}"Food stays on the cell where you ate it while your body slides over it, one segment per step. Organs trigger in order".`,
    limits: "Where food comes from.",
  },
  histories,
  resolve,
  model: play,
  reached,
  driver,
  // What is in the gut and where, and which organs acted on it.
  check: (_, trace, expected) =>
    agrees("order", trace, expected, ({ ate, food, gut, acts }) => ({
      ate,
      food,
      gut: gut.map(({ under, cell }) => [under, cell]),
      acts: acts.map(({ organ, cell }) => [organ, cell]),
    })),
  calibrations: [
    {
      name: "an organ that acts twice",
      law: "order",
      history: { constructed: "stomach" },
      corrupt: changed(({ acts }) =>
        acts.length ? { acts: [...acts, ...acts] } : undefined,
      ),
    },
  ],
});

oracleProperty<History, Played, Plan>({
  id: "worth",
  owns: ["src/engine/snake.ts", "src/engine/gut.ts"],
  law: {
    statement:
      "For every organ a food meets, the food's worth changes as the README's table says.",
    authority: `${RULES}the table of organs, and "food through a Stomach and then a Doubler pays 6, and the other way round 4".`,
    limits:
      "The numbers are for tuning. What a burst dissolves and pays, and a segment that grows as food reaches a Hoarder, are open readings.",
  },
  histories,
  resolve,
  model: play,
  reached,
  driver,
  check: (_, trace, expected) =>
    agrees("worth", trace, expected, ({ acts, gut, walls }) => ({
      acts: acts.map(({ organ, pieces }) => [organ, pieces]),
      gut: gut.map(({ pieces }) => pieces),
      walls,
    })),
  calibrations: [
    {
      name: "a doubler that adds one",
      law: "worth",
      history: { constructed: "stomach" },
      corrupt: changed(({ acts }) =>
        acts[0]?.organ === "doubler"
          ? { acts: [{ ...acts[0], pieces: [4] }] }
          : undefined,
      ),
    },
  ],
});

oracleProperty<History, Played, Plan>({
  id: "payout",
  owns: ["src/engine/snake.ts", "src/engine/gut.ts"],
  law: {
    statement:
      "For every food eaten, its worth is paid out on the step it leaves the tail, and one plain segment grows there.",
    authority: `${RULES}"it pays out as nutrition when it leaves the tail" and "Each payout adds a plain segment at the tail."`,
    limits: "Steps that hurt the snake.",
  },
  histories,
  resolve,
  model: play,
  reached,
  driver,
  check: (_, trace, expected) =>
    agrees("payout", trace, expected, ({ paid, cells, body }) => ({
      paid,
      cells,
      body,
    })),
  calibrations: [
    {
      name: "a payout that grows nothing",
      law: "payout",
      history: { constructed: "payout" },
      corrupt: changed(({ paid, cells, body }: Frame) =>
        paid.length
          ? { cells: cells.slice(0, -1), body: body.slice(0, -1) }
          : undefined,
      ),
    },
  ],
});
