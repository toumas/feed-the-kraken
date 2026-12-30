import type { Organ, Segment } from "./gut";
import { pick } from "./random";
import { enter, type Room, type RoomPlan, step } from "./room";
import { buy, type Offer } from "./shop";
import type { Dir, Event } from "./snake";

const SIZE = 15;
/** The rooms of a run, each asking more than the last. */
export const ROOMS: RoomPlan[] = [
  { size: SIZE, quota: 15, limit: 130, servings: 3, rocks: 4 },
  { size: SIZE, quota: 60, limit: 150, servings: 3, rocks: 9 },
  { size: SIZE, quota: 220, limit: 170, servings: 3, rocks: 14 },
];
const PRICES: Record<Organ, number> = {
  stomach: 2,
  doubler: 4,
  splitter: 3,
  hoarder: 3,
  gland: 2,
  ghost: 1,
};
const OFFERS = 3;
/** A run starts with one organ, so that the first food shows what it does. */
const NEWBORN: Segment[] = [null, null, "stomach", null, null, null];

export interface Run {
  /** The room the snake is in, or has just left, from 0. */
  level: number;
  phase: "room" | "shop" | "won" | "lost";
  room: Room;
  /** The body to take into the next room. */
  body: readonly Segment[];
  offers: Offer[];
  /** Which way the snake last went. */
  heading: Dir;
  /** The way that a wall blocks, until the player turns. */
  blocked: Dir | null;
  /** Turns the player has asked for, the next one first. */
  turns: Dir[];
  seed: number;
}

const BACK: Record<Dir, Dir> = {
  up: "down",
  down: "up",
  left: "right",
  right: "left",
};
/** Turns that wait their turn, so that two quick ones both count. */
const WAITING = 2;

function goIn(level: number, body: readonly Segment[], seed: number): Run {
  const room = enter(ROOMS[level], body, seed);
  return {
    level,
    phase: "room",
    room,
    body,
    offers: [],
    heading: "right",
    blocked: null,
    turns: [],
    seed: room.seed,
  };
}

export const start = (seed: number): Run => goIn(0, NEWBORN, seed);

/**
 * Asks for a turn. A turn back on the neck is no turn, and neither is one to
 * where the snake already goes.
 */
export function turn(run: Run, dir: Dir): Run {
  const { turns, heading, blocked } = run;
  const last = turns.at(-1) ?? heading;
  const isIdle = turns.length === 0 && blocked !== null;
  if (dir === BACK[last] || turns.length === WAITING) return run;
  if (isIdle ? dir === blocked : dir === last) return run;
  return { ...run, turns: [...turns, dir] };
}

/** One step of the game. A snake that a wall stopped waits for a turn. */
export function tick(run: Run): { run: Run; events: Event[] } {
  const [turned, ...turns] = run.turns;
  if (run.phase !== "room" || (run.blocked && !turned))
    return { run, events: [] };
  const dir = turned ?? run.heading;
  const { room, events } = step(run.room, dir);
  const isHit = events.some(({ type }) => type === "hit");
  const next: Run = {
    ...run,
    room,
    // A turn asked for before the wall was seen does not count after it.
    turns: isHit ? [] : turns,
    heading: isHit ? run.heading : dir,
    blocked: isHit ? dir : null,
  };
  if (room.status === "dead" || room.status === "starved")
    return { run: { ...next, phase: "lost" }, events };
  if (room.status !== "left") return { run: next, events };
  const { body } = room.board;
  if (run.level === ROOMS.length - 1)
    return { run: { ...next, body, phase: "won" }, events };
  return { run: stock({ ...next, body, phase: "shop" }), events };
}

/** Puts organs on sale, no two alike. */
function stock(run: Run): Run {
  if (run.offers.length === OFFERS) return run;
  const organs = Object.keys(PRICES) as Organ[];
  const [organ, seed] = pick(
    run.seed,
    organs.filter((o) => run.offers.every((offer) => offer.organ !== o)),
  );
  const offers = [...run.offers, { organ, price: PRICES[organ] }];
  return stock({ ...run, seed, offers });
}

/** Buys an offer for a plain segment, or changes nothing when it cannot. */
export function purchase(run: Run, offer: Offer, slot: number): Run {
  const body = buy(run.body, offer, slot);
  if (!body) return run;
  return { ...run, body, offers: run.offers.filter((o) => o !== offer) };
}

export const leaveShop = (run: Run): Run =>
  goIn(run.level + 1, run.body, run.seed);
