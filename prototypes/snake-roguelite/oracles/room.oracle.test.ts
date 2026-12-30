/**
 * This oracle owns the deal a room makes with the player: reach the quota
 * within the step limit and the exit opens, stay and rocks fall. It is checked
 * on the room that `enter(plan, body, seed)` and `step(room, dir)` return. It
 * owns `src/engine/room.ts`.
 *
 * ```ts
 * step(room, "up").room.status // → "open" on the step that the quota is reached
 * step(room, "up").room.status // → "starved" on the last step, when it is not
 * step(room, "up").room.status // → "left" when the head enters the exit
 * step(room, "up").room.board.walls // → one rock more, ever sooner, when the exit is open
 * ```
 *
 * Why does a player starve with a belly full of food? Only food that has left
 * the tail counts, and a long snake digests slowly. Food that is still inside
 * on the last step is worth nothing, and food that pays out on that very step
 * opens the exit.
 *
 * Three parts decide it: the intake, all that has paid out so far; the steps
 * taken; and, once the exit is open, the steps since then.
 *
 * For every room, it is lost to hunger exactly on the step that uses up the
 * limit with the intake below the quota: "Reach a nutrition quota within a
 * step limit." For every room, the exit opens on the step that the intake
 * reaches the quota, and the room is over when the head enters it, and not
 * before: "Then the exit opens: leave, or stay". For every open room, rocks
 * fall while the snake stays, each after a shorter wait than the last, down to
 * 3 steps: "hazards ramp up". When these break, a player loses a room they
 * had won, or can stay for free.
 *
 * The model adds up the food that the driver saw pay out, and counts steps. A
 * pilot plays the room, since what lies where is up to chance: it goes for the
 * food, for the exit or for a wall, or stays, in turns that the history sets.
 * The driver also plays each step on the bare board, so what the room put on
 * it stands out.
 *
 * Limits: the numbers are for tuning. The rest are readings that the README
 * lists as open: a wall takes no step; the board always holds its servings;
 * what the room puts down lands on a free cell that the head can reach, and a
 * rock not within 2 steps of the head nor beside the exit. Which free cell is
 * up to chance, with a new roll each time. Where nothing fits, nothing is put down. Rooms of
 * 9 to 15 cells a side.
 */
import {
  differs,
  type GeneratedHistories,
  type Observation,
  oracleProperty,
  pass,
} from "@tanstack/oracles";
import * as fc from "fast-check";
import { enter, type Room, step } from "../src/engine/room";
import { advance, type Event, isAlive } from "../src/engine/snake";
import { type Goal, steer } from "./pilot";

const RULES =
  "README.md, The rules, approved by Tuomas Ukkola (GitHub toumas), 2026-12-30: ";

// --- Histories --------------------------------------------------------------

interface History {
  seed: number;
  size: number;
  /** Segments behind the head, all plain. */
  tail: number;
  quota: number;
  limit: number;
  servings: number;
  rocks: number;
  /** What the player goes for, and for how many steps. */
  legs: [goal: Goal, steps: number][];
}
/** More servings than any board has cells. */
const MOST = 15 * 15;
const between = (min: number, max: number) => fc.integer({ min, max });
const goal = fc.constantFrom<Goal[]>("food", "food", "exit", "stay", "wall");
const arbitrary: fc.Arbitrary<History> = fc.record({
  seed: fc.integer(),
  size: between(9, 15),
  tail: between(2, 8),
  quota: between(1, 6),
  limit: between(1, 200),
  // Now and then more food than the board has cells.
  servings: fc.oneof(
    { weight: 9, arbitrary: between(1, 4) },
    { weight: 1, arbitrary: fc.constant(MOST) },
  ),
  rocks: between(0, 8),
  legs: fc.array(fc.tuple(goal, between(1, 80)), {
    minLength: 1,
    maxLength: 4,
    size: "max",
  }),
});
const plain: History = {
  seed: 7,
  size: 15,
  tail: 5,
  quota: 3,
  limit: 200,
  servings: 3,
  rocks: 6,
  legs: [
    ["food", 80],
    ["stay", 12],
    ["exit", 60],
  ],
};
/** The step on which a room opens for a player who goes for food. */
function opening(history: History) {
  let steps = 0;
  try {
    let room = enter(history, Array(history.tail + 1).fill(null), history.seed);
    for (; room.status === "hungry" && steps < history.limit; steps += 1)
      room = step(room, steer(room, "food")).room;
  } catch {
    // A room that throws fails in the driver, under a law.
  }
  return Math.max(steps, 2);
}
const cases: Record<string, History> = {
  open: plain,
  left: {
    ...plain,
    seed: 11,
    legs: [
      ["food", 80],
      ["exit", 80],
    ],
  },
  starved: { ...plain, limit: 6 },
  // The last food pays out on the last step, or one step too late.
  "open on the last step": { ...plain, limit: opening(plain) },
  "starved while digesting": { ...plain, limit: opening(plain) - 1 },
  wall: {
    ...plain,
    tail: 8,
    legs: [
      ["wall", 9],
      ["food", 70],
    ],
  },
  dead: { ...plain, tail: 3, legs: [["wall", 30]] },
  rock: {
    ...plain,
    legs: [
      ["food", 80],
      ["stay", 40],
    ],
  },
  "shortest wait": {
    ...plain,
    tail: 3,
    quota: 1,
    rocks: 0,
    legs: [
      ["food", 40],
      ["stay", 80],
    ],
  },
  "nowhere to open": {
    ...plain,
    quota: 1,
    servings: MOST,
    legs: [["food", 40]],
  },
  "no rocks": { ...plain, rocks: 0 },
};

// --- Model ------------------------------------------------------------------

/** The cells the head can walk to, its body left out. */
function walkable(size: number, head: number, walls: readonly number[]) {
  const blocked = new Set(walls);
  const reach = new Set([head]);
  for (const cell of reach)
    for (const near of [cell - size, cell - 1, cell + 1, cell + size])
      if (
        near >= 0 &&
        near < size * size &&
        apart(size, cell, near) === 1 &&
        !blocked.has(near)
      )
        reach.add(near);
  return reach;
}
const apart = (size: number, a: number, b: number) =>
  Math.abs((a % size) - (b % size)) +
  Math.abs(Math.floor(a / size) - Math.floor(b / size));
/** The cells with nothing on them that the head can walk to. */
const freeOn = ({ size, cells, walls, food }: Room["board"]) =>
  [...walkable(size, cells[0], walls)].filter(
    (cell) => !cells.includes(cell) && !food.includes(cell),
  );
/** Whether a rock may fall on a cell. */
const isClear = (
  { size, cells }: Room["board"],
  exit: number | null,
  cell: number,
) =>
  apart(size, cell, cells[0]) > 2 &&
  (exit === null || apart(size, cell, exit) > 1);

/** What the driver saw on a step, apart from what the room makes of it. */
interface Seen {
  /** What paid out. */
  paid: number;
  isHit: boolean;
  isAlive: boolean;
  /** Whether the head is in the exit that was open before the step. */
  isInExit: boolean;
  /** The board as the snake left it, before the room put anything on it. */
  bare: Room["board"];
  /** What happened to the snake, and what the room says has happened. */
  events: { snake: Event[]; room: Event[] };
  /** What the room made of it. */
  room: Pick<
    Room,
    "nutrition" | "steps" | "status" | "exit" | "board" | "seed"
  >;
}
interface Owed {
  nutrition: number;
  steps: number;
  status: Room["status"];
  isOpen: boolean;
  /** How many rocks fell on the step. */
  rocks: number;
}
function model(
  { quota, limit, rocks }: History,
  trace: readonly Observation[],
) {
  let intake = 0;
  let taken = 0;
  let isOpen = false;
  let status: Room["status"] = "hungry";
  // Steps since the exit opened, and on which of them the next rock falls.
  let stayed = 0;
  let wait = 10;
  let falls = wait;
  const seen = trace.filter(({ checkpoint }) => checkpoint === "step");
  return seen.map(({ value }, i): Owed => {
    const { paid, isHit, isAlive, isInExit, bare } = value as Seen;
    let fallen = i ? 0 : rocks;
    intake += paid;
    if (!isAlive) status = "dead";
    else if (isInExit) status = "left";
    else if (i && !isHit && isOpen) {
      stayed += 1;
      if (stayed === falls) {
        fallen = 1;
        wait = Math.max(3, wait - 1);
        falls += wait;
      }
    } else if (i && !isHit) {
      taken += 1;
      isOpen = intake >= quota && freeOn(bare).length > 0;
      if (isOpen) status = "open";
      else if (intake < quota && taken === limit) status = "starved";
    }
    return {
      nutrition: intake,
      steps: Math.max(0, limit - taken),
      status,
      isOpen,
      rocks: fallen,
    };
  });
}

function reached(
  { rocks, quota }: History,
  trace: readonly Observation[],
  owed: Owed[],
) {
  const states = new Set<string>();
  if (!rocks) states.add("no rocks");
  let fallen = 0;
  owed.forEach(({ status, steps, rocks }, i) => {
    const { isHit, bare } = trace[i].value as Seen;
    if (status !== "hungry") states.add(status);
    if (isHit && status !== "dead") states.add("wall");
    if (status === "open" && !steps) states.add("open on the last step");
    if (status === "starved" && bare.gut.length)
      states.add("starved while digesting");
    if (i) fallen += rocks;
  });
  if (fallen) states.add("rock");
  if (owed.some((o) => o.status === "hungry" && o.nutrition >= quota))
    states.add("nowhere to open");
  if (fallen > 8) states.add("shortest wait");
  return states;
}

// --- Driver -----------------------------------------------------------------

function driver(
  h: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const see = (room: Room, seen: Omit<Seen, "room">) => {
    const { nutrition, steps, status, exit, board, seed } = room;
    const result = { nutrition, steps, status, exit, board, seed };
    observe("step", structuredClone({ ...seen, room: result }));
  };
  try {
    let room = enter(h, Array(h.tail + 1).fill(null), h.seed);
    const nothing = { paid: 0, isHit: false, isAlive: true, isInExit: false };
    const bare = { ...room.board, walls: [], food: [] };
    see(room, { ...nothing, bare, events: { snake: [], room: [] } });
    for (const [goal, steps] of h.legs)
      for (let i = 0; i < steps; i += 1) {
        if (room.status !== "hungry" && room.status !== "open") return;
        const { exit } = room;
        const dir = steer(room, goal);
        const { board: bare, events } = advance(room.board, dir);
        const next = step(room, dir);
        room = next.room;
        see(room, {
          events: { snake: events, room: next.events },
          paid: events.reduce(
            (sum, e) => sum + (e.type === "paid" ? e.nutrition : 0),
            0,
          ),
          isHit: events.some(({ type }) => type === "hit"),
          isAlive: isAlive(bare),
          isInExit: exit !== null && bare.cells[0] === exit,
          bare,
        });
      }
  } catch (error) {
    observe("error", String(error));
  }
}

// --- Check ------------------------------------------------------------------

/** The cells that hold something new. */
const added = (now: readonly number[], before: readonly number[]) =>
  now.filter((cell) => !before.includes(cell));

/** What a law speaks about on a step, as it is and as it is owed. */
type View = (
  seen: Seen,
  owed: Owed,
  history: History,
  before: Seen | undefined,
) => [is: unknown, owes: unknown];
const judge =
  (law: string, view: View) =>
  (history: History, trace: readonly Observation[], owed: Owed[]) => {
    const before = (i: number) => trace[i - 1]?.value as Seen | undefined;
    const views = trace.map(({ checkpoint, value }, i) =>
      checkpoint === "step"
        ? view(value as Seen, owed[i], history, before(i))
        : [value, "no error"],
    );
    const [is, owes] = [0, 1].map((side) => views.map((v) => v[side]));
    return differs("step", law, is, owes) ?? pass;
  };

/** Whether the next pick is left to a new roll of the dice. */
const isRolled = (room: Seen["room"], before: Seen | undefined, h: History) =>
  room.seed !== (before ? before.room.seed : h.seed);

const histories: GeneratedHistories<History> = {
  arbitrary,
  runs: 60,
  fixedSeeds: [1212],
  bases: 1,
  states: Object.keys(cases),
  constructed: Object.entries(cases).map(([name, value]) => ({
    name,
    enters: [name],
    build: () => value,
  })),
};
/** A wrong answer: the last step the driver saw, changed. */
const ending =
  (wrong: (seen: Seen) => Partial<Seen["room"]>) =>
  (trace: readonly Observation[]) =>
    trace.map((item, i) => {
      if (i < trace.length - 1) return item;
      const seen = item.value as Seen;
      const room = { ...seen.room, ...wrong(seen) };
      return { ...item, value: { ...seen, room } };
    });

// --- Laws -------------------------------------------------------------------

oracleProperty<History, Owed[]>({
  id: "limit",
  owns: ["src/engine/room.ts"],
  law: {
    statement:
      "For every room, it is lost to hunger exactly on the step that uses up the limit with the intake below the quota.",
    authority: `${RULES}"Reach a nutrition quota within a step limit."`,
    limits:
      "Open readings: a wall takes no step, and the board always holds its servings, on free cells that the head can reach.",
  },
  histories,
  model,
  reached,
  driver,
  check: judge("limit", ({ bare, room }, owed, history, before) => {
    const { servings, size } = history;
    const { nutrition, steps, status, exit, board } = room;
    const free = freeOn({ ...board, food: bare.food }).filter(
      (cell) => cell !== exit,
    );
    const isOver = status !== "hungry" && status !== "open";
    const lacks = isOver ? 0 : servings - bare.food.length;
    const served = added(board.food, bare.food);
    return [
      {
        ...{ nutrition, steps, status },
        food: board.food.length,
        misplaced: served.filter((cell) => !free.includes(cell)),
        isDoubled: new Set(board.food).size < board.food.length,
        isRolled: !served.length || isRolled(room, before, history),
        isInside: board.cells.every((cell) => cell >= 0 && cell < size * size),
      },
      {
        nutrition: owed.nutrition,
        steps: owed.steps,
        status: owed.status,
        // Nothing is served once the room is over, or where nothing fits.
        food: bare.food.length + Math.min(lacks, free.length),
        misplaced: [],
        isDoubled: false,
        isRolled: true,
        isInside: true,
      },
    ];
  }),
  calibrations: [
    {
      name: "a room that lets a starved snake go on",
      law: "limit",
      history: { constructed: "starved" },
      corrupt: ending(() => ({ status: "hungry" })),
    },
  ],
});

oracleProperty<History, Owed[]>({
  id: "exit",
  owns: ["src/engine/room.ts"],
  law: {
    statement:
      "For every room, the exit opens on the step that the intake reaches the quota, and the room is over when the head enters it, and not before.",
    authority: `${RULES}"Then the exit opens: leave, or stay".`,
    limits:
      "Open reading: the exit lies on a free cell that the head can reach.",
  },
  histories,
  model,
  reached,
  driver,
  check: judge("exit", ({ bare, room }, owed, history, before) => {
    const { status, exit } = room;
    const old = before?.room.exit ?? null;
    const isFree = exit !== null && freeOn(bare).includes(exit);
    // It opens where nothing lies, and stays there.
    const isInPlace =
      old === null ? isFree && isRolled(room, before, history) : exit === old;
    return [
      { status, isOpen: exit !== null, isInPlace },
      { status: owed.status, isOpen: owed.isOpen, isInPlace: owed.isOpen },
    ];
  }),
  calibrations: [
    {
      name: "an exit that never lets the snake out",
      law: "exit",
      history: { constructed: "left" },
      corrupt: ending(() => ({ status: "open" })),
    },
  ],
});

oracleProperty<History, Owed[]>({
  id: "hazards",
  owns: ["src/engine/room.ts"],
  law: {
    statement:
      "For every open room, rocks fall while the snake stays, each after a shorter wait than the last, down to 3 steps.",
    authority: `${RULES}"or stay for extra length while hazards ramp up".`,
    limits:
      "The numbers are for tuning. Open reading: a rock lands on a free cell, not within 2 steps of the head nor beside the exit.",
  },
  histories,
  model,
  reached,
  driver,
  check: judge("hazards", ({ bare, room, events }, owed, history, before) => {
    const { exit, board } = room;
    const { cells, body, gut } = board;
    const rocks = added(board.walls, bare.walls);
    const free = freeOn(bare).filter((cell) => isClear(bare, exit, cell));
    const misplaced = rocks.filter((cell) => !free.includes(cell));
    // The snake and the walls that stood are left as they were, and the room
    // tells what happened to the snake.
    const kept = bare.walls.filter((cell) => board.walls.includes(cell));
    return [
      {
        ...{ rocks: rocks.length, misplaced, kept, cells, body, gut },
        isRolled: !rocks.length || isRolled(room, before, history),
        events: events.room,
      },
      {
        rocks: Math.min(owed.rocks, free.length),
        misplaced: [],
        kept: bare.walls,
        cells: bare.cells,
        body: bare.body,
        gut: bare.gut,
        isRolled: true,
        events: events.snake,
      },
    ];
  }),
  calibrations: [
    {
      name: "a rock out of turn",
      law: "hazards",
      history: { constructed: "rock" },
      corrupt: ending(({ bare }) => ({
        board: { ...bare, walls: [...bare.walls, 0, 1] },
      })),
    },
  ],
});
