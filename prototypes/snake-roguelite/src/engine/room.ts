import type { Segment } from "./gut";
import { pick } from "./random";
import {
  advance,
  type Board,
  type Dir,
  type Event,
  isAlive,
  neighbour,
} from "./snake";

/** What a room asks, and what lies in it. */
export interface RoomPlan {
  size: number;
  /** The nutrition that opens the exit. */
  quota: number;
  /** The steps in which to reach it. */
  limit: number;
  /** How much food lies on the board at a time. */
  servings: number;
  rocks: number;
}

export interface Room {
  board: Board;
  quota: number;
  nutrition: number;
  /** Steps left to reach the quota. */
  steps: number;
  servings: number;
  exit: number | null;
  /** Once the exit is open: steps until the next rock falls. */
  rockIn: number;
  /** Steps between the last rock and the next. */
  rockGap: number;
  seed: number;
  status: "hungry" | "open" | "left" | "starved" | "dead";
}

const FIRST_GAP = 10;
const LAST_GAP = 3;
const DIRS: Dir[] = ["up", "right", "down", "left"];

/** Steps between two cells, walls and all left out. */
const distance = (size: number, a: number, b: number) =>
  Math.abs((a % size) - (b % size)) +
  Math.abs(Math.floor(a / size) - Math.floor(b / size));

/** The free cells that the head could reach if its body were not there. */
function freeCells({ size, cells, walls, food }: Board): number[] {
  const [head] = cells;
  const blocked = new Set(walls);
  const reach = new Set([head]);
  for (const cell of reach)
    for (const dir of DIRS) {
      const next = neighbour(size, cell, dir);
      if (next !== null && !blocked.has(next)) reach.add(next);
    }
  for (const cell of [...cells, ...food]) reach.delete(cell);
  return [...reach];
}

/** Puts food on free cells until the room's servings are out. */
function serve(room: Room): Room {
  const { board, servings, exit } = room;
  let { seed } = room;
  const food = [...board.food];
  let free = freeCells(board).filter((cell) => cell !== exit);
  while (food.length < servings && free.length) {
    const [cell, next] = pick(seed, free);
    seed = next;
    food.push(cell);
    free = free.filter((other) => other !== cell);
  }
  return { ...room, seed, board: { ...board, food } };
}

function open(room: Room): Room {
  const free = freeCells(room.board);
  if (!free.length) return room;
  const [exit, seed] = pick(room.seed, free);
  return {
    ...room,
    exit,
    seed,
    rockIn: FIRST_GAP,
    rockGap: FIRST_GAP,
    status: "open",
  };
}

/** Drops a rock, but not in the face of the snake. */
function dropRock(room: Room, isClear = (_: number) => true): Room {
  const { board } = room;
  const free = freeCells(board).filter(
    (cell) => distance(board.size, cell, board.cells[0]) > 2 && isClear(cell),
  );
  if (!free.length) return room;
  const [rock, seed] = pick(room.seed, free);
  return { ...room, seed, board: { ...board, walls: [...board.walls, rock] } };
}

/** The room as the snake comes in, coiled in a hole on the left. */
export function enter(
  { size, quota, limit, servings, rocks }: RoomPlan,
  body: readonly Segment[],
  seed: number,
): Room {
  const hole = Math.floor(size / 2) * size;
  const cells = body.map(() => hole);
  let room: Room = {
    board: { size, cells, body, gut: [], walls: [], food: [] },
    quota,
    nutrition: 0,
    steps: limit,
    servings,
    exit: null,
    rockIn: 0,
    rockGap: 0,
    seed,
    status: "hungry",
  };
  for (let i = 0; i < rocks; i += 1) room = dropRock(room);
  return serve(room);
}

/** One step of the snake in its room. */
export function step(before: Room, dir: Dir): { room: Room; events: Event[] } {
  const { board, events } = advance(before.board, dir);
  let nutrition = before.nutrition;
  for (const event of events)
    if (event.type === "paid") nutrition += event.nutrition;
  const room = { ...before, board, nutrition };
  const become = (room: Room) => ({ room, events });
  if (!isAlive(board)) return become({ ...room, status: "dead" });
  // A wall stops the snake, and no step is counted.
  if (events.some(({ type }) => type === "hit")) return become(serve(room));
  if (board.cells[0] === room.exit) return become({ ...room, status: "left" });
  const { exit } = room;
  if (exit !== null) {
    const rockIn = room.rockIn - 1;
    if (rockIn) return become(serve({ ...room, rockIn }));
    const rockGap = Math.max(LAST_GAP, room.rockGap - 1);
    // A rock does not fall at the door either.
    return become(
      serve(
        dropRock(
          { ...room, rockGap, rockIn: rockGap },
          (cell) => distance(board.size, cell, exit) > 1,
        ),
      ),
    );
  }
  // With the quota reached and no free cell for the exit, the snake plays on.
  const steps = Math.max(0, room.steps - 1);
  if (nutrition >= room.quota) return become(serve(open({ ...room, steps })));
  if (!steps) return become({ ...room, steps, status: "starved" });
  return become(serve({ ...room, steps }));
}
