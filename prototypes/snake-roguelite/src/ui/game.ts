import { type Run, start, tick, turn } from "../engine/run";
import type { Dir, Event } from "../engine/snake";

/** A run in real time. */
export interface Game {
  run: Run;
  /** Where the segments lay before the last step, to draw what is between. */
  before: readonly number[];
  /** How much of the time until the next step has passed, from 0 to 1. */
  progress: number;
  /** Slow motion left, from 0 to 1. */
  focus: number;
  isSlow: boolean;
  /** Whether the snake waits in its hole for the first turn. */
  isWaiting: boolean;
  isPaused: boolean;
  /** The most that one piece of food has paid. */
  biggest: number;
  longest: number;
}

/** Milliseconds per step, by room. */
const PACE = [170, 160, 150];
const SLOWER = 3;
/** Milliseconds that slow motion lasts, and that it takes to come back. */
const FOCUS_LASTS = 5000;
const FOCUS_RETURNS = 12000;

/** The game with the snake in its hole, at the start of a room. */
export function enterRoom(game: Game, run: Run): Game {
  const before = run.room.board.cells;
  const rest = { progress: 1, focus: 1, isSlow: false, isPaused: false };
  return { ...game, ...rest, run, before, isWaiting: true };
}

export function newGame(seed: number): Game {
  const run = start(seed);
  const blank = { biggest: 0, longest: run.body.length } as Game;
  return enterRoom(blank, run);
}

export const isPlaying = ({ run, isPaused }: Game) =>
  run.phase === "room" && !isPaused;

/** Asks for a turn. Any direction gets the snake out of its hole. */
export function steer(game: Game, dir: Dir): Game {
  if (!isPlaying(game)) return game;
  return { ...game, run: turn(game.run, dir), isWaiting: false };
}

/** Lets time pass, at most one step of it. */
export function pass(game: Game, ms: number): { game: Game; events: Event[] } {
  if (!isPlaying(game) || game.isWaiting) return { game, events: [] };
  const isSlow = game.isSlow && game.focus > 0;
  const focus = isSlow
    ? Math.max(0, game.focus - ms / FOCUS_LASTS)
    : Math.min(1, game.focus + ms / FOCUS_RETURNS);
  const pace = PACE[game.run.level] * (isSlow ? SLOWER : 1);
  const progress = game.progress + ms / pace;
  // Slow motion that has run out stays out until it is asked for again.
  const now = { ...game, focus, isSlow, progress: Math.min(1, progress) };
  if (progress < 1) return { game: now, events: [] };
  const { run, events } = tick(game.run);
  if (run === game.run) return { game: now, events };
  const paid = events.map((e) => (e.type === "paid" ? e.nutrition : 0));
  return {
    game: {
      ...now,
      run,
      before: game.run.room.board.cells,
      progress: progress % 1,
      biggest: Math.max(game.biggest, ...paid),
      longest: Math.max(game.longest, run.room.board.cells.length),
    },
    events,
  };
}
