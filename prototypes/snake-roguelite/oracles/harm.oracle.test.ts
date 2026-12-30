/**
 * This oracle owns what hurts the snake: its own body, walls and the edge. It
 * is checked on the board and the events that `advance(board, dir)` returns,
 * and on `isAlive(board)`. It owns `src/engine/snake.ts`.
 *
 * ```ts
 * advance(board, "up") // → the body ahead of the bite, and walls where the rest lay
 * advance(board, "right") // → 3 segments shorter and no farther, when a wall is ahead
 * advance(board, "down") // → unhurt, when a ghost rib lies there
 * isAlive(board) // → false below length 3
 * ```
 *
 * What does a bite cost when the head has crossed its own body before? The
 * head may meet two segments on one cell, a ghost rib and a plain one. The
 * rib lets it through and the plain one does not, so the snake is cut there.
 * And the piece that comes off may lie under what is left of the snake: no
 * wall rises there, or the snake would stand in it.
 *
 * Two parts decide it. The trail is every cell the head has stood on, with
 * the body on its newest end. The bite is the first segment from the head,
 * other than a rib, on the cell that the head enters.
 *
 * For every step onto the snake's own body, it keeps what is ahead of the
 * bite and loses the rest with the food in it, and the severed piece becomes a
 * wall: "You lose everything behind the bite, including undigested food, and
 * the severed piece becomes a wall." For every step into a wall or over the
 * edge, the snake loses 3 tail segments: "Hitting a wall costs 3 tail
 * segments." For every step onto a ghost rib, nothing is lost: "you can cross
 * your body here". For every snake that loses segments, it is dead exactly
 * when fewer than 3 are left: "You die below length 3."
 *
 * The model and the histories are the digestion oracle's. The constructed
 * histories go round in small circles to bite, to follow the tail and to
 * cross a rib, and up against the edge and a wall.
 *
 * Limits: four readings that the README lists as open. The tip of the tail is
 * safe to enter unless food pays out there. A wall stops the snake where it
 * is. Food under the 3 lost segments is lost. No wall rises under the snake.
 * Whether a player can turn back on the neck is not decided here; a snake
 * that does is cut there like anywhere else.
 */
import {
  type GeneratedHistories,
  type Observation,
  oracleProperty,
} from "@tanstack/oracles";
import {
  agrees,
  arbitrary,
  changed,
  driver,
  type History,
  type Meeting,
  type Plan,
  play,
  resolve,
} from "./trail";

const RULES =
  "README.md, The rules, approved by Tuomas Ukkola (GitHub toumas), 2026-12-30: ";

// --- Histories --------------------------------------------------------------

// A snake in the middle of the board that goes right, with its body behind.
const middle: History = {
  size: 10,
  head: [5, 5],
  lie: [],
  body: [null, "stomach", null, null, "doubler"],
  walls: [],
  food: [],
  moves: ["ahead"],
};
const circle = (rounds: number): History["moves"] => [
  "ahead",
  ...Array(rounds).fill("right"),
];
const cases: Record<string, History> = {
  body: { ...middle, moves: [...circle(3), "ahead", "ahead"] },
  "body and food": {
    ...middle,
    food: [[6, 5]],
    moves: ["ahead", "ahead", "right", "right", "right"],
  },
  "paying tail tip": {
    ...middle,
    body: [null, null, null],
    food: [[6, 5]],
    moves: circle(4),
  },
  "tail tip": { ...middle, body: [null, null, null], moves: circle(6) },
  rib: {
    ...middle,
    body: [null, null, "ghost", null, null],
    moves: [...circle(3), "ahead", "ahead"],
  },
  // Round twice: the rib lies three behind the head, a plain one seven.
  "rib and body": {
    ...middle,
    size: 10,
    head: [9, 5],
    body: [null, null, "ghost", null, null, null, null, null, null],
    moves: ["right", "right", ...Array(8).fill("right")],
  },
  // Across a rib and back into the body, whose tail lies under the crossing.
  "piece under the snake": {
    ...middle,
    body: [null, null, null, null, "ghost", ...Array(6).fill(null)],
    moves: [
      ...(["ahead", "ahead", "right", "right", "ahead", "right"] as const),
      ...(["ahead", "right", "right", "ahead"] as const),
    ],
  },
  edge: { ...middle, head: [9, 5], moves: ["ahead", "right"] },
  wall: { ...middle, walls: [[6, 5]], moves: ["ahead", "left"] },
  "wall and food": {
    ...middle,
    body: [null, null, null, null, null, null],
    food: [[6, 5]],
    walls: [[9, 5]],
    moves: Array(5).fill("ahead"),
  },
  killed: { ...middle, body: [null, null, null, null], walls: [[6, 5]] },
  "turned back": { ...middle, moves: ["back"] },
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

type Played = ReturnType<typeof play>;
function reached(_: Plan, __: unknown, { frames, met }: Played) {
  const states = new Set<string>(met);
  states.delete("nothing");
  frames.forEach(({ gut, lost, isAlive }, i) => {
    const before = frames[i - 1];
    const crossed = before && new Set(before.cells).size < before.cells.length;
    if (met[i] === "body" && crossed) states.add("rib and body");
    if (met[i] === "body" && before) {
      const bite = before.cells.length - lost[0][1];
      const [kept, piece] = [
        before.cells.slice(0, bite),
        before.cells.slice(bite + 1),
      ];
      if (piece.some((cell) => kept.includes(cell)))
        states.add("piece under the snake");
    }
    if (met[i] === "wall" && gut.length < (before?.gut.length ?? 0))
      states.add("wall and food");
    if (!isAlive) states.add(met[i] === "body" ? "turned back" : "killed");
  });
  return states;
}

// --- Laws -------------------------------------------------------------------

/** Compares whole steps where the head met one of these, else only losses. */
const onMeeting =
  (law: string, ...meetings: Meeting[]) =>
  (_: Plan, trace: readonly Observation[], expected: Played) =>
    agrees(law, trace, expected, (frame, i) =>
      meetings.includes(expected.met[i]) ? frame : frame.lost,
    );

oracleProperty<History, Played, Plan>({
  id: "bite",
  owns: ["src/engine/snake.ts"],
  law: {
    statement:
      "For every step onto the snake's own body, it keeps what is ahead of the bite and loses the rest with the food in it, and the severed piece becomes a wall.",
    authority: `${RULES}"You lose everything behind the bite, including undigested food, and the severed piece becomes a wall."`,
    limits:
      "Open readings: the tip of the tail is safe unless food pays out there, and no wall rises under the snake.",
  },
  histories,
  resolve,
  model: play,
  reached,
  driver,
  check: onMeeting(
    "bite",
    "body",
    "body and food",
    "paying tail tip",
    "tail tip",
  ),
  calibrations: [
    {
      name: "a severed piece that vanishes",
      law: "bite",
      history: { constructed: "body" },
      corrupt: changed(({ lost }) => (lost.length ? { walls: [] } : undefined)),
    },
  ],
});

oracleProperty<History, Played, Plan>({
  id: "wall",
  owns: ["src/engine/snake.ts"],
  law: {
    statement:
      "For every step into a wall or over the edge, the snake loses 3 tail segments.",
    authority: `${RULES}"Hitting a wall costs 3 tail segments."`,
    limits:
      "Open readings: the snake stays where it is, and food under the lost segments is lost.",
  },
  histories,
  resolve,
  model: play,
  reached,
  driver,
  check: onMeeting("wall", "edge", "wall"),
  calibrations: [
    {
      name: "a wall that costs 2",
      law: "wall",
      history: { constructed: "edge" },
      corrupt: changed(({ lost }) =>
        lost.length ? { lost: [["hit", 2]] } : undefined,
      ),
    },
  ],
});

oracleProperty<History, Played, Plan>({
  id: "rib",
  owns: ["src/engine/snake.ts"],
  law: {
    statement: "For every step onto a ghost rib, the snake loses nothing.",
    authority: `${RULES}the Ghost rib: "you can cross your body here".`,
    limits: "A plain segment on the same cell still stops the head.",
  },
  histories,
  resolve,
  model: play,
  reached,
  driver,
  check: onMeeting("rib", "rib"),
  calibrations: [
    {
      name: "a rib that is bitten",
      law: "rib",
      history: { constructed: "rib" },
      corrupt: changed(({ cells }) =>
        new Set(cells).size < cells.length
          ? { lost: [["bitten", 3]] }
          : undefined,
      ),
    },
  ],
});

oracleProperty<History, Played, Plan>({
  id: "death",
  owns: ["src/engine/snake.ts"],
  law: {
    statement:
      "For every snake that loses segments, it is dead exactly when fewer than 3 are left.",
    authority: `${RULES}"You die below length 3."`,
    limits: "A room can also be lost to its step limit, which its oracle owns.",
  },
  histories,
  resolve,
  model: play,
  reached,
  driver,
  // The length says how close it was.
  check: (_, trace, expected) =>
    agrees("death", trace, expected, ({ isAlive, cells }) => [
      isAlive,
      cells.length,
    ]),
  calibrations: [
    {
      name: "a snake that outlives itself",
      law: "death",
      history: { constructed: "killed" },
      corrupt: changed(({ isAlive }) =>
        isAlive ? undefined : { isAlive: true },
      ),
    },
  ],
});
