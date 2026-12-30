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
  | { type: "paid"; cell: number; nutrition: number };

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

/** One step of the snake. */
export function advance(board: Board, dir: Dir): Step {
  const target = neighbour(board.size, board.cells[0], dir);
  return target === null ? { board, events: [] } : slide(board, target);
}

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
