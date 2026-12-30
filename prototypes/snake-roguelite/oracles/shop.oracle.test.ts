/**
 * This oracle owns what a purchase does to the body: it is paid for in plain
 * segments, and the organ takes the place of one that is left. It is checked
 * on what `buy(body, offer, slot)` and `pay(body, price)` return, and it owns
 * `src/engine/shop.ts`.
 *
 * ```ts
 * buy([head, null, null, null, null], { organ: "doubler", price: 1 }, 2) // → [head, null, "doubler", null]
 * buy([head, null, "stomach", null], { organ: "doubler", price: 1 }, 1) // → [head, "doubler", "stomach"]
 * buy([head, null, "stomach"], { organ: "doubler", price: 1 }, 1) // → null: no plain segment would be left
 * ```
 *
 * What happens to a Stomach that sits at the very tip of the tail when you
 * pay? It stays. Only plain segments are money, so the ones ahead of it go,
 * and it moves up: paying can bring an organ closer to the head, but never
 * past another organ.
 *
 * Two parts decide it: the purse, the plain segments behind the head, and the
 * line, the organs in their order.
 *
 * For every purchase, the purse loses the price and no organ is lost: "Pay in
 * plain segments". For every purchase, the organ takes the place of the plain
 * segment that the player chose from those that are left, and nothing else in
 * the line moves: "swap an organ in for any plain segment you have left. The
 * shop does not reorder organs." For every purchase that cannot be paid, or
 * that names no plain segment, there is no purchase at all.
 *
 * The model takes segments out of the purse one at a time, from the tail. The
 * histories try every kind of body up to 13 segments, with prices and places
 * beyond what it has.
 *
 * Limits: which offers the shop makes, and their prices, are for tuning. Two
 * readings that the README lists as open: the plain segments nearest the tail
 * go first, and the shop never leaves a snake shorter than 3.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { Organ, Segment } from "../src/engine/gut";
import { buy, pay } from "../src/engine/shop";

const RULES =
  "README.md, The rules, approved by Tuomas Ukkola (GitHub toumas), 2026-12-30: ";

// --- Histories --------------------------------------------------------------

const ORGANS = [
  "stomach",
  "doubler",
  "splitter",
  "hoarder",
  "gland",
  "ghost",
] as const;
interface History {
  /** The segments behind the head. */
  tail: Segment[];
  organ: Organ;
  price: number;
  slot: number;
}
const arbitrary: fc.Arbitrary<History> = fc.record({
  tail: fc.array(
    fc.oneof(
      { weight: 3, arbitrary: fc.constant(null) },
      { weight: 1, arbitrary: fc.constantFrom(...ORGANS) },
    ),
    { minLength: 2, maxLength: 12, size: "max" },
  ),
  organ: fc.constantFrom(...ORGANS),
  price: fc.integer({ min: 0, max: 7 }),
  slot: fc.integer({ min: 0, max: 13 }),
});
const offer = { organ: "doubler", price: 2, slot: 2 } as const;
const cases: Record<string, History> = {
  bought: { ...offer, tail: [null, null, null, null, null] },
  "organ at the tip": { ...offer, tail: [null, null, null, null, "stomach"] },
  "all but one spent": {
    ...offer,
    slot: 3,
    tail: ["ghost", "gland", null, null, null],
  },
  "nothing left to swap": {
    ...offer,
    slot: 1,
    tail: ["ghost", "gland", null, null],
  },
  "too short": { ...offer, slot: 1, tail: [null, null, null] },
  "just long enough": { ...offer, slot: 1, tail: [null, null, null, null] },
  "slot taken": { ...offer, tail: [null, "stomach", null, null, null] },
  "slot of the head": { ...offer, slot: 0, tail: [null, null, null, null] },
  "slot beyond the tail": { ...offer, slot: 9, tail: [null, null, null, null] },
  free: { ...offer, price: 0, tail: [null, null] },
};

// --- Model ------------------------------------------------------------------

interface Outcome {
  /** The body once it has paid, or null when it cannot. */
  paid: Segment[] | null;
  bought: Segment[] | null;
}
function model({ tail, organ, price, slot }: History): Outcome {
  const line = [...tail];
  for (let due = price; due > 0; due -= 1) {
    const coin = line.lastIndexOf(null);
    if (coin < 0) return { paid: null, bought: null };
    line.splice(coin, 1);
  }
  // With the head, a snake is alive from 3 segments on.
  if (!line.includes(null) || line.length < 2)
    return { paid: null, bought: null };
  const paid = [null, ...line];
  if (slot === 0 || slot >= paid.length || paid[slot] !== null)
    return { paid, bought: null };
  return { paid, bought: paid.map((s, at) => (at === slot ? organ : s)) };
}

function reached({ tail, price, slot }: History, _: unknown, owed: Outcome) {
  const purse = tail.filter((s) => s === null).length;
  const { paid, bought } = owed;
  const states: [boolean, string][] = [
    [bought !== null, "bought"],
    [paid !== null && price > 0 && tail.at(-1) !== null, "organ at the tip"],
    [bought !== null && purse === price + 1, "all but one spent"],
    [purse === price && tail.length - price >= 2, "nothing left to swap"],
    [purse > price && tail.length - price < 2, "too short"],
    [bought !== null && tail.length - price === 2, "just long enough"],
    [Boolean(paid?.[slot]), "slot taken"],
    [paid !== null && slot === 0, "slot of the head"],
    [paid !== null && slot >= paid.length, "slot beyond the tail"],
    [bought !== null && price === 0, "free"],
  ];
  return states.filter(([is]) => is).map(([, name]) => name);
}

// --- Driver -----------------------------------------------------------------

function driver(
  { tail, organ, price, slot }: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const body = Object.freeze([null, ...tail]);
  try {
    observe("paid", pay(body, price));
    observe("bought", buy(body, { organ, price }, slot));
  } catch (error) {
    observe("error", String(error));
  }
}

// --- Laws -------------------------------------------------------------------

const histories = {
  arbitrary,
  runs: 300,
  fixedSeeds: [1212],
  bases: 1,
  states: Object.keys(cases),
  constructed: Object.entries(cases).map(([name, value]) => ({
    name,
    enters: [name],
    build: () => value,
  })),
};

oracleProperty<History, Outcome>({
  id: "payment",
  owns: ["src/engine/shop.ts"],
  law: {
    statement:
      "For every purchase, the snake pays the price in plain segments and loses no organ, or, when it cannot, there is no purchase.",
    authority: `${RULES}"Pay in plain segments, and swap an organ in for any plain segment you have left."`,
    limits:
      "Open readings: the plain segments nearest the tail go first, and the shop never leaves a snake shorter than 3.",
  },
  histories,
  model,
  reached,
  driver,
  check: (_, [paid], owed) =>
    differs("paid", "payment", paid, {
      checkpoint: "paid",
      value: owed.paid,
    }) ?? pass,
  calibrations: [
    {
      name: "a shop that takes the organ at the tip",
      law: "payment",
      history: { constructed: "organ at the tip" },
      corrupt: (trace) =>
        trace.map((seen) => ({ ...seen, value: [null, null, null, null] })),
    },
  ],
});

oracleProperty<History, Outcome>({
  id: "swap",
  owns: ["src/engine/shop.ts"],
  law: {
    statement:
      "For every purchase, the organ takes the place of the plain segment that the player chose from those that are left, and nothing else moves.",
    authority: `${RULES}"swap an organ in for any plain segment you have left. The shop does not reorder organs."`,
    limits: "Which offers the shop makes.",
  },
  histories,
  model,
  reached,
  driver,
  check: (_, [, bought], owed) =>
    differs("bought", "swap", bought, {
      checkpoint: "bought",
      value: owed.bought,
    }) ?? pass,
  calibrations: [
    {
      name: "an organ that lands one place on",
      law: "swap",
      history: { constructed: "bought" },
      corrupt: ([paid]) => [
        paid,
        { checkpoint: "bought", value: [null, null, null, "doubler"] },
      ],
    },
  ],
});
