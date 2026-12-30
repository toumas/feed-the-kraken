import { differs, type Observation, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { Segment } from "../src/engine/gut";
import { advance, type Board, type Dir, isAlive } from "../src/engine/snake";

// What the two oracles of the snake share: how a history is written, the
// model of the rules, and the driver that plays the same moves on the engine.

// --- Histories --------------------------------------------------------------

/** Where to go, as seen from the head. */
type Turn = "ahead" | "left" | "right" | "back";
type Spot = [x: number, y: number];
export interface History {
  size: number;
  head: Spot;
  /** How the body lies, from the head to the tail. */
  lie: Turn[];
  /** What the segments behind the head are. */
  body: Segment[];
  walls: Spot[];
  food: Spot[];
  moves: Turn[];
}

const ORGANS = [
  "stomach",
  "doubler",
  "splitter",
  "hoarder",
  "gland",
  "ghost",
] as const;
const coordinate = fc.integer({ min: 0, max: 9 });
const spot: fc.Arbitrary<Spot> = fc.tuple(coordinate, coordinate);
const turn = fc.oneof(
  { weight: 6, arbitrary: fc.constant<Turn>("ahead") },
  { weight: 3, arbitrary: fc.constant<Turn>("left") },
  { weight: 3, arbitrary: fc.constant<Turn>("right") },
  { weight: 1, arbitrary: fc.constant<Turn>("back") },
);
const segment = fc.oneof(
  { weight: 5, arbitrary: fc.constant(null) },
  { weight: 3, arbitrary: fc.constantFrom(...ORGANS) },
);
export const arbitrary: fc.Arbitrary<History> = fc.record({
  size: fc.integer({ min: 4, max: 10 }),
  head: spot,
  lie: fc.array(turn, { maxLength: 18, size: "max" }),
  body: fc.array(segment, { minLength: 2, maxLength: 18, size: "max" }),
  walls: fc.array(spot, { maxLength: 12, size: "max" }),
  food: fc.array(spot, { maxLength: 14, size: "max" }),
  moves: fc.array(turn, { minLength: 1, maxLength: 40, size: "max" }),
});

/** The board a history starts from, with cells as "x,y", and its moves. */
export interface Plan {
  size: number;
  /** Where the segments lie, the head first. */
  cells: string[];
  body: Segment[];
  walls: string[];
  food: string[];
  moves: Dir[];
}

const DIRS: Dir[] = ["up", "right", "down", "left"];
const TURNS: Turn[] = ["ahead", "right", "back", "left"];
const rotate = (dir: Dir, turn: Turn) =>
  DIRS[(DIRS.indexOf(dir) + TURNS.indexOf(turn)) % 4];
const BESIDE: Record<Dir, Spot> = {
  up: [0, -1],
  right: [1, 0],
  down: [0, 1],
  left: [-1, 0],
};
const at = (cell: string) => cell.split(",").map(Number) as Spot;
/** The cell beside another one, or null off the board. */
function beside(size: number, cell: string, [dx, dy]: Spot) {
  const [x, y] = at(cell);
  const isOn = (n: number) => n >= 0 && n < size;
  return isOn(x + dx) && isOn(y + dy) ? `${x + dx},${y + dy}` : null;
}

/**
 * Lays the snake out from its head. A body that finds no room to lie stays
 * coiled where it is, as it does in the hole it comes out of. Walls and food
 * lie where nothing else does.
 */
export function resolve(h: History): Plan {
  const { size } = h;
  const on = ([x, y]: Spot) => `${x % size},${y % size}`;
  const cells = [on(h.head)];
  let heading: Dir = "left";
  let first: Dir | null = null;
  h.body.forEach((_, i) => {
    const last = cells[cells.length - 1];
    const ways: Turn[] = [h.lie[i] ?? "ahead", "ahead", "left", "right"];
    if (!first) ways.push("back");
    const way = ways
      .map((turn) => rotate(heading, turn))
      .find((dir) => {
        const next = beside(size, last, BESIDE[dir]);
        return next !== null && !cells.includes(next);
      });
    if (way) {
      cells.push(beside(size, last, BESIDE[way]) as string);
      heading = way;
      first ??= way;
    } else cells.push(last);
  });
  const taken = new Set(cells);
  const free = (spots: Spot[]) =>
    spots.map(on).filter((cell) => !taken.has(cell) && taken.add(cell));
  let ahead = rotate(first ?? "left", "back");
  return {
    size,
    cells,
    body: [null, ...h.body],
    walls: free(h.walls),
    food: free(h.food),
    moves: h.moves.map((turn) => {
      ahead = rotate(ahead, turn);
      return ahead;
    }),
  };
}

// --- Model ------------------------------------------------------------------

/** What an organ made of the food on a cell. */
export interface Act {
  organ: string;
  cell: string;
  /** What the pieces are worth, one by one. */
  pieces: number[];
}
export interface Frame {
  cells: string[];
  body: Segment[];
  /** Undigested food: the segment over it, its cell and its pieces. */
  gut: { under: number; cell: string; pieces: number[] }[];
  walls: string[];
  food: string[];
  ate: string[];
  acts: Act[];
  /** The food that left the tail, and its worth. */
  paid: [cell: string, nutrition: number][];
  /** The segments lost, and how. */
  lost: [how: string, segments: number][];
  isAlive: boolean;
}

/** What the head met on a step. */
export type Meeting =
  | "nothing"
  | "body"
  | "body and food"
  | "paying tail tip"
  | "tail tip"
  | "rib"
  | "edge"
  | "wall";

/**
 * The rules, over the trail of every cell the head has stood on. The body is
 * the newest end of the trail, as long as the snake, and food stays on the
 * trail where it was eaten, so neither ever moves here: only the head does.
 */
export function play(plan: Plan): { frames: Frame[]; met: Meeting[] } {
  const { size, moves } = plan;
  const trail = [...plan.cells].reverse();
  let body = plan.body;
  let meals: { eaten: number; pieces: number[] }[] = [];
  const walls = new Set(plan.walls);
  const food = new Set(plan.food);
  const frames: Frame[] = [];
  const met: Meeting[] = [];
  /** How far behind the head a place on the trail is. */
  const behind = (place: number) => trail.length - 1 - place;

  for (const dir of moves) {
    const ate: string[] = [];
    const acts: Act[] = [];
    const paid: Frame["paid"] = [];
    const lost: Frame["lost"] = [];
    const lose = (how: string, left: number) => {
      lost.push([how, body.length - left]);
      body = body.slice(0, left);
      meals = meals.filter(({ eaten }) => behind(eaten) < left);
    };
    const to = beside(size, trail[trail.length - 1], BESIDE[dir]);
    const covers = body.map((_, i) => trail[trail.length - 1 - i]);
    let meeting: Meeting = "nothing";
    if (to === null || walls.has(to)) {
      meeting = to === null ? "edge" : "wall";
      lose("hit", body.length - 3);
    } else {
      const last = body.length - 1;
      const isPaying = meals.some(({ eaten }) => behind(eaten) === last);
      const there = covers.flatMap((cell, i) => (cell === to ? [i] : []));
      const solid = there.filter((i) => body[i] !== "ghost");
      const [bite] = solid.filter((i) => i !== last || isPaying);
      if (bite !== undefined) {
        const eaten = meals.length;
        lose("bitten", bite);
        meeting = eaten > meals.length ? "body and food" : "body";
        if (bite === last) meeting = "paying tail tip";
        // What is cut off lies where it was, but not under the snake.
        for (const cell of covers.slice(bite))
          if (cell !== to && !covers.slice(0, bite).includes(cell))
            walls.add(cell);
      } else if (solid.length) meeting = "tail tip";
      else if (there.length) meeting = "rib";
      if (body.length >= 3) {
        trail.push(to);
        for (const meal of meals) {
          const cell = trail[meal.eaten];
          const under = behind(meal.eaten);
          if (under === body.length) {
            paid.push([cell, meal.pieces.reduce((sum, p) => sum + p, 0)]);
            body = [...body, null];
            meals = meals.filter((other) => other !== meal);
            continue;
          }
          const organ = body[under];
          const grow = (by: number) => {
            meal.pieces = meal.pieces.map((piece) => piece + by);
          };
          if (organ === "stomach") grow(2);
          if (organ === "doubler")
            meal.pieces = meal.pieces.map((piece) => piece * 2);
          if (organ === "splitter")
            meal.pieces = meal.pieces.flatMap((p) => [p / 2, p / 2]);
          if (organ === "hoarder")
            grow(body.filter((s, i) => i > under && s === null).length);
          if (organ === "gland") {
            const [x, y] = at(cell);
            const burst = [...walls].filter((wall) => {
              const [wx, wy] = at(wall);
              return Math.max(Math.abs(wx - x), Math.abs(wy - y)) === 1;
            });
            for (const wall of burst) walls.delete(wall);
            grow(burst.length);
          }
          if (organ && organ !== "ghost")
            acts.push({ organ, cell, pieces: [...meal.pieces] });
        }
        if (food.delete(to)) {
          ate.push(to);
          meals = [...meals, { eaten: trail.length - 1, pieces: [1] }];
        }
      }
    }
    met.push(meeting);
    frames.push({
      cells: body.map((_, i) => trail[trail.length - 1 - i]),
      body,
      gut: meals.map(({ eaten, pieces }) => ({
        under: behind(eaten),
        cell: trail[eaten],
        pieces: [...pieces],
      })),
      walls: [...walls].sort(),
      food: [...food].sort(),
      ate,
      acts,
      paid,
      lost,
      isAlive: body.length >= 3,
    });
    if (body.length < 3) break;
  }
  return { frames, met };
}

// --- Driver -----------------------------------------------------------------

/**
 * Plays the moves on the engine and records each step in the model's words. A
 * board is frozen before each step, so a step that wrote on it would throw.
 */
export function driver(
  { size, moves, ...start }: Plan,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const number = (cell: string) => {
    const [x, y] = at(cell);
    return y * size + x;
  };
  const name = (cell: number) => `${cell % size},${Math.floor(cell / size)}`;
  const freeze = <T extends object>(value: T): T => {
    for (const part of Object.values(value))
      if (part && typeof part === "object") freeze(part);
    return Object.freeze(value);
  };
  let board: Board = {
    size,
    cells: start.cells.map(number),
    body: start.body,
    gut: [],
    walls: start.walls.map(number),
    food: start.food.map(number),
  };
  try {
    for (const dir of moves) {
      const { board: next, events } = advance(freeze(board), dir);
      const frame: Frame = {
        cells: next.cells.map(name),
        body: [...next.body],
        gut: next.gut.map(({ at, value, pieces }) => ({
          under: at,
          cell: name(next.cells[at]),
          pieces: Array<number>(pieces).fill(value),
        })),
        walls: next.walls.map(name).sort(),
        food: next.food.map(name).sort(),
        ate: [],
        acts: [],
        paid: [],
        lost: [],
        isAlive: isAlive(next),
      };
      for (const event of events) {
        if (event.type === "ate") frame.ate.push(name(event.cell));
        else if (event.type === "paid")
          frame.paid.push([name(event.cell), event.nutrition]);
        else if (event.type === "organ")
          frame.acts.push({
            organ: event.organ,
            cell: name(event.cell),
            pieces: Array<number>(event.pieces).fill(event.value),
          });
        else frame.lost.push([event.type, event.lost]);
      }
      observe("step", frame);
      if (!isAlive(next)) break;
      board = next;
    }
  } catch (error) {
    observe("error", String(error));
  }
}

// --- Check ------------------------------------------------------------------

/**
 * Compares what one law speaks about, step by step. `view` picks it from a
 * step, the engine's and the model's alike.
 */
export const agrees = (
  law: string,
  trace: readonly Observation[],
  { frames }: { frames: Frame[] },
  view: (frame: Frame, step: number) => unknown,
) =>
  differs(
    "step",
    law,
    trace.map(({ checkpoint, value }, i) =>
      checkpoint === "step" ? view(value as Frame, i) : value,
    ),
    frames.map(view),
  ) ?? pass;

/** A wrong answer: the trace with one step changed. */
export const changed =
  (wrong: (frame: Frame) => Partial<Frame> | undefined) =>
  (trace: readonly Observation[]) => {
    const step = trace.findIndex(({ value }) => wrong(value as Frame));
    return trace.map((seen, i) => {
      const frame = seen.value as Frame;
      return i === step
        ? { ...seen, value: { ...frame, ...wrong(frame) } }
        : seen;
    });
  };
