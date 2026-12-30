import type { Room } from "../src/engine/room";
import { type Dir, neighbour } from "../src/engine/snake";

/** What a player is after. */
export type Goal = "food" | "exit" | "stay" | "wall";

const DIRS: Dir[] = ["up", "right", "down", "left"];

/**
 * Steers for a player: the shortest way to the food or the exit, any safe way
 * to stay, or the nearest wall. It plays the room for the room oracle, which
 * judges only what the room makes of the moves.
 */
export function steer({ board, exit }: Room, goal: Goal): Dir {
  const { size, cells, walls, food } = board;
  const [head] = cells;
  const next = (cell: number, dir: Dir) => neighbour(size, cell, dir);
  const rocks = new Set<number | null>(walls);
  const body = new Set<number | null>(cells.slice(0, -1));
  if (goal === "wall") {
    const isWall = (dir: Dir) => {
      const cell = next(head, dir);
      return cell === null || rocks.has(cell);
    };
    return (
      DIRS.find(isWall) ??
      DIRS.find((dir) => !body.has(next(head, dir))) ??
      "up"
    );
  }
  const isFree = (cell: number | null): cell is number =>
    cell !== null &&
    !rocks.has(cell) &&
    !body.has(cell) &&
    (goal === "exit" || cell !== exit);
  /** The cells to be reached by a first move, the nearest first. */
  const reach = (first: Dir) => {
    const start = next(head, first);
    const seen = new Map<number, number>();
    if (isFree(start)) seen.set(start, 1);
    for (const [cell, steps] of seen)
      for (const dir of DIRS) {
        const beyond = next(cell, dir);
        if (isFree(beyond) && !seen.has(beyond)) seen.set(beyond, steps + 1);
      }
    return seen;
  };
  const ways = DIRS.map((dir) => ({ dir, cells: reach(dir) }));
  const targets = goal === "exit" && exit !== null ? [exit] : food;
  const cost = ({ cells }: (typeof ways)[number]) =>
    goal === "stay"
      ? -cells.size
      : Math.min(...targets.map((t) => cells.get(t) ?? 1000 - cells.size));
  return ways.sort((a, b) => cost(a) - cost(b))[0].dir;
}
