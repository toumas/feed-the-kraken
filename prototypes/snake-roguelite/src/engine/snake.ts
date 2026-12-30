import { type Digestive, digest, type Meal, type Segment } from "./gut";

export type Dir = "up" | "right" | "down" | "left";

/** The board and the snake on it. A cell is `y * size + x`. */
export interface Board {
  size: number;
  /** Where the segments lie, the head first. */
  cells: readonly number[];
  /** What the segments are, the head first. The head holds no organ. */
  body: readonly Segment[];
  /** Food in the gut, the oldest first. */
  gut: readonly Meal[];
  walls: readonly number[];
  food: readonly number[];
}

export type Event =
  | { type: "ate"; cell: number }
  | {
      type: "organ";
      cell: number;
      organ: Digestive;
      value: number;
      pieces: number;
    }
  | { type: "paid"; cell: number; nutrition: number }
  | { type: "bitten" | "hit"; lost: number };

export interface Step {
  board: Board;
  events: Event[];
}

const MOVES: Record<Dir, [number, number]> = {
  up: [0, -1],
  right: [1, 0],
  down: [0, 1],
  left: [-1, 0],
};

/** The cell next to `cell`, or null beyond the edge of the board. */
export function neighbour(size: number, cell: number, dir: Dir): number | null {
  const [dx, dy] = MOVES[dir];
  const x = (cell % size) + dx;
  const y = Math.floor(cell / size) + dy;
  return x < 0 || y < 0 || x >= size || y >= size ? null : y * size + x;
}

/** Whether two cells touch, by a side or a corner. */
const touch = (size: number, a: number, b: number) =>
  Math.abs((a % size) - (b % size)) <= 1 &&
  Math.abs(Math.floor(a / size) - Math.floor(b / size)) <= 1;

/** The tail segments that a wall costs. */
const WALL_COST = 3;
/** A shorter snake is dead. */
export const SHORTEST = 3;

export const isAlive = ({ cells }: Board) => cells.length >= SHORTEST;

/** One step of the snake. A dead one takes no more steps. */
export function advance(board: Board, dir: Dir): Step {
  const { size, cells, body, gut, walls } = board;
  const target = neighbour(size, cells[0], dir);
  if (target === null || walls.includes(target)) {
    const kept = keep(board, cells.length - WALL_COST);
    return { board: kept, events: [{ type: "hit", lost: WALL_COST }] };
  }
  const tail = cells.length - 1;
  // The tip of the tail leaves its cell, unless food there pays out.
  const isLeaving = !gut.some(({ at }) => at === tail);
  const bite = cells.findIndex(
    (cell, at) =>
      cell === target && body[at] !== "ghost" && !(at === tail && isLeaving),
  );
  if (bite === -1) return slide(board, target);
  const kept = keep(board, bite);
  const severed = cells
    .slice(bite)
    .filter((cell) => cell !== target && !kept.cells.includes(cell));
  const cut = { ...kept, walls: [...new Set([...walls, ...severed])] };
  const bitten: Event = { type: "bitten", lost: cells.length - bite };
  if (!isAlive(cut)) return { board: cut, events: [bitten] };
  const step = slide(cut, target);
  return { board: step.board, events: [bitten, ...step.events] };
}

/** The snake without its tail from `length` on, and the food in there. */
const keep = (board: Board, length: number): Board => ({
  ...board,
  cells: board.cells.slice(0, length),
  body: board.body.slice(0, length),
  gut: board.gut.filter(({ at }) => at < length),
});

/** Moves the body along by one cell, over the food in its gut. */
function slide(board: Board, target: number): Step {
  const { size } = board;
  const cells = [target, ...board.cells.slice(0, -1)];
  const body = [...board.body];
  const gut: Meal[] = [];
  const events: Event[] = [];
  let { walls, food } = board;
  for (const eaten of board.gut) {
    const meal = { ...eaten, at: eaten.at + 1 };
    const cell = board.cells[eaten.at];
    if (meal.at === cells.length) {
      cells.push(cell);
      body.push(null);
      const nutrition = meal.value * meal.pieces;
      events.push({ type: "paid", cell, nutrition });
      continue;
    }
    const organ = body[meal.at];
    if (!organ || organ === "ghost") {
      gut.push(meal);
      continue;
    }
    const left =
      organ === "gland" ? walls.filter((w) => !touch(size, w, cell)) : walls;
    const digested = digest(organ, meal, {
      plainBehind: body.slice(meal.at).filter((s) => s === null).length,
      wallsBeside: walls.length - left.length,
    });
    walls = left;
    gut.push(digested);
    const { value, pieces } = digested;
    events.push({ type: "organ", cell, organ, value, pieces });
  }
  if (food.includes(target)) {
    food = food.filter((f) => f !== target);
    gut.push({ at: 0, value: 1, pieces: 1 });
    events.push({ type: "ate", cell: target });
  }
  return { board: { size, cells, body, gut, walls, food }, events };
}
