/**
 * This oracle owns the rule for valid role counts, checked on what
 * `isValidRoleCounts` answers the lobby screen and what `isValidComposition`
 * answers the manual deal. It owns those two functions in
 * app/utils/role-utils.ts.
 *
 * ```ts
 * isValidRoleCounts({ SAILOR: 3, PIRATE: 1, CULT_LEADER: 1, CULTIST: 0 }, 5) // → true
 * isValidRoleCounts({ SAILOR: 3, PIRATE: 1, CULT_LEADER: 1, CULTIST: 0 }, 6) // → false: they total 5
 * isValidRoleCounts({ SAILOR: 3, PIRATE: 1, CULT_LEADER: 2, CULTIST: 0 }, 6) // → false: two Cult Leaders
 * isValidComposition(picks, 5, counts) // → true when the picks tally to valid counts for 5 seats
 * ```
 *
 * Counts arrive from a phone as JSON, so the screen must refuse what the
 * server refuses: `{ SAILOR: 4, PIRATE: 0, CULT_LEADER: 1, CULTIST: 0,
 * CAPTAIN: 0 }` totals five, yet it is not a set of role counts.
 *
 * The rule has two parts. The shape: an object with exactly the four role
 * keys, each a whole number of 0 or more, and one Cult Leader. The total:
 * the four numbers add up to the seats. The lobby enables Start, and the
 * server starts, only on counts with both; the server stores counts that
 * have the shape while the host is still editing the total.
 *
 * For every value sent as role counts and every seat count,
 * `isValidRoleCounts` is true exactly when the value has the shape and its
 * total is the seat count (decision by Tuomas Ukkola, GitHub tuk-solita,
 * 2026-12-19, with the deal-gate law's rule for Start). For every list of
 * picks, seat count and counts value, `isValidComposition` is true exactly
 * when the counts are valid for the seats and the picks are those counts:
 * as many picks as seats, and each role picked as often as its count
 * (gameMachine.ts picksDealt: "every seat has confirmed a pick that matches
 * the role counts"). A pick that names no role never matches.
 *
 * The model states both rules from the key set, the numbers and a tally,
 * without the production functions. Histories vary each part on its own:
 * a missing, extra or renamed key, values that are negative, fractional,
 * NaN, infinite, -0 or strings, zero or two Cult Leaders, values that are
 * not objects at all, seat counts that are negative, fractional or NaN,
 * and picks that match, miss by one, run long or short, or name no role
 * (CAPTAIN, constructor). The driver records each answer, and any throw.
 *
 * Limits: counts with inherited keys (a prototype) are not tried, since
 * counts arrive as JSON.
 */

import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { Role, RoleCounts } from "../../app/types";
import {
  isValidComposition,
  isValidRoleCounts,
} from "../../app/utils/role-utils";
import { calibration, check, histories } from "./voyage";

const ROLES = ["SAILOR", "PIRATE", "CULT_LEADER", "CULTIST"] as const;

// --- Histories --------------------------------------------------------------

// One number as a phone could send it.
const amount = fc.oneof(
  { weight: 8, arbitrary: fc.integer({ min: -1, max: 7 }) },
  fc.constantFrom(-0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "2", null),
);
const arbitrary = fc.record({
  seats: fc.oneof(
    { weight: 8, arbitrary: fc.integer({ min: -1, max: 14 }) },
    fc.constantFrom(-0, 2.5, Number.NaN),
  ),
  // The value sent: role numbers, or something that is not an object.
  shape: fc.constantFrom(
    "counts",
    "counts",
    "counts",
    "counts",
    "missing",
    "extra",
    "renamed",
    "null",
    "number",
    "string",
    "array",
  ),
  sailors: amount,
  pirates: amount,
  leaders: fc.constantFrom<unknown>(1, 1, 1, 0, 2, "1"),
  cultists: amount,
  // fit: the Sailors fill the seats the other numbers leave.
  fit: fc.boolean(),
  // The picks: the counts' own roles turned by `turn`, changed by `slip`;
  // or picks drawn freely.
  dealt: fc.boolean(),
  turn: fc.nat({ max: 13 }),
  slip: fc.constantFrom("none", "none", "swap", "extra", "short", "foreign"),
  free: fc.array(
    fc.constantFrom("SAILOR", "PIRATE", "CULT_LEADER", "CULTIST", "CAPTAIN"),
    { maxLength: 14, size: "max" },
  ),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;

// The value a history sends as counts.
function sent(h: History): unknown {
  const fill =
    typeof h.pirates === "number" &&
    typeof h.cultists === "number" &&
    typeof h.seats === "number"
      ? h.seats - 1 - h.pirates - h.cultists
      : h.sailors;
  const counts: Record<string, unknown> = {
    SAILOR: h.fit ? fill : h.sailors,
    PIRATE: h.pirates,
    CULT_LEADER: h.leaders,
    CULTIST: h.cultists,
  };
  switch (h.shape) {
    case "missing":
      delete counts.CULTIST;
      return counts;
    case "extra":
      return { ...counts, CAPTAIN: 0 };
    case "renamed": {
      const { CULTIST, ...rest } = counts;
      return { ...rest, CULTISTS: CULTIST };
    }
    case "null":
      return null;
    case "number":
      return 4;
    case "string":
      return "four";
    case "array":
      return [h.sailors, h.pirates, h.leaders, h.cultists];
    default:
      return counts;
  }
}

// The picks a history confirms.
function picks(h: History): string[] {
  const value = sent(h) as Record<string, unknown> | null;
  if (!h.dealt || typeof value !== "object" || value === null)
    return [...h.free];
  const deck = ROLES.flatMap((r) => {
    const n = value[r];
    return typeof n === "number" && Number.isInteger(n) && n > 0 && n < 20
      ? Array<string>(n).fill(r)
      : [];
  });
  const turned = deck.map((_, i) => deck[(i + h.turn) % deck.length]);
  switch (h.slip) {
    case "swap":
      return turned.length > 0
        ? [turned[0] === "PIRATE" ? "SAILOR" : "PIRATE", ...turned.slice(1)]
        : turned;
    case "extra":
      return [...turned, "SAILOR"];
    case "short":
      return turned.slice(1);
    case "foreign":
      return turned.length > 0 ? ["constructor", ...turned.slice(1)] : turned;
    default:
      return turned;
  }
}

const base: History = {
  seats: 5,
  shape: "counts",
  sailors: 3,
  pirates: 1,
  leaders: 1,
  cultists: 0,
  fit: false,
  dealt: true,
  turn: 2,
  slip: "none",
  free: [],
};
const cases = {
  valid: base,
  wrongTotal: { ...base, seats: 6 },
  twoLeaders: { ...base, leaders: 2, sailors: 2 },
  extraKey: { ...base, shape: "extra" },
  missingKey: { ...base, shape: "missing", cultists: 0 },
  notCounts: { ...base, shape: "null" },
  fraction: { ...base, sailors: 1.5 },
  wrongPick: { ...base, slip: "swap" },
  foreignPick: { ...base, slip: "foreign" },
  extraPick: { ...base, slip: "extra" },
} satisfies Record<string, History>;
type State = keyof typeof cases;

// --- Model ------------------------------------------------------------------

// The shape: exactly the four role keys, whole numbers of 0 or more, one
// Cult Leader.
function shaped(value: unknown): value is RoleCounts {
  if (typeof value !== "object" || value === null) return false;
  const keys = Object.keys(value).sort();
  const v = value as Record<string, unknown>;
  return (
    JSON.stringify(keys) === JSON.stringify([...ROLES].sort()) &&
    ROLES.every(
      (r) =>
        typeof v[r] === "number" &&
        Number.isInteger(v[r]) &&
        (v[r] as number) >= 0,
    ) &&
    v.CULT_LEADER === 1
  );
}
const valid = (value: unknown, seats: number) =>
  shaped(value) && ROLES.reduce((s, r) => s + value[r], 0) === seats;

function model(h: History) {
  const counts = sent(h);
  const p = picks(h);
  const tally = (r: string) => p.filter((x) => x === r).length;
  const ok = valid(counts, h.seats);
  return {
    counts: [ok],
    picks: [
      ok &&
        p.length === h.seats &&
        ROLES.every((r) => tally(r) === (counts as RoleCounts)[r]),
    ],
  };
}

function reached(h: History): State[] {
  const counts = sent(h);
  const out: State[] = [];
  const m = model(h);
  if (m.counts[0]) out.push("valid");
  if (shaped(counts) && !m.counts[0]) out.push("wrongTotal");
  const v = counts as Record<string, unknown> | null;
  if (h.shape === "counts" && v?.CULT_LEADER === 2) out.push("twoLeaders");
  if (h.shape === "extra") out.push("extraKey");
  if (h.shape === "missing") out.push("missingKey");
  if (h.shape === "null") out.push("notCounts");
  if (h.shape === "counts" && v?.SAILOR === 1.5) out.push("fraction");
  if (m.counts[0] && h.dealt) {
    if (h.slip === "swap") out.push("wrongPick");
    if (h.slip === "foreign") out.push("foreignPick");
    if (h.slip === "extra") out.push("extraPick");
  }
  return out;
}

// --- Driver -----------------------------------------------------------------

type Observe = (checkpoint: string, value: unknown) => void;
function driver(h: History, observe: Observe) {
  const counts = sent(h) as RoleCounts;
  try {
    observe("counts", isValidRoleCounts(counts, h.seats));
  } catch (error) {
    observe("error", String(error));
  }
  try {
    observe(
      "picks",
      // A phone may send a pick that names no role.
      isValidComposition(picks(h) as Role[], h.seats, counts),
    );
  } catch (error) {
    observe("error", String(error));
  }
}

// --- Laws -------------------------------------------------------------------

const decision = "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-19: ";
const laws: [string, "counts" | "picks", string, string, State][] = [
  [
    "counts-valid",
    "counts",
    "For every value sent as role counts and every seat count, isValidRoleCounts is true exactly when the value is an object with exactly the four role keys, each a whole number of 0 or more, one Cult Leader, and a total equal to the seat count.",
    `${decision}the lobby screen's check agrees with the server's (party/oracles/deal.oracle.test.ts, deal-gate: Start only on counts that fit the seats); LobbyView and RoleCountEditor show Start and the counts' state from it.`,
    "valid",
  ],
  [
    "counts-picks",
    "picks",
    "For every list of picks, seat count and value sent as counts, isValidComposition is true exactly when the counts are valid for the seats, there are as many picks as seats, and each role is picked as often as its count.",
    `party/machine/gameMachine.ts, picksDealt: "Whether every seat has confirmed a pick that matches the role counts." ${decision}the check takes the counts it compares with; the rulebook's table lives only in the deal.`,
    "foreignPick",
  ],
];

for (const [law, field, statement, authority, at] of laws) {
  oracleProperty<History, ReturnType<typeof model>>({
    id: law,
    owns: [
      "app/utils/role-utils.ts#isValidRoleCounts",
      "app/utils/role-utils.ts#isValidComposition",
    ],
    law: {
      statement,
      authority,
      limits:
        "Counts with inherited keys are not tried: counts arrive as JSON.",
    },
    histories: histories(arbitrary, cases),
    model,
    reached: (h) => reached(h),
    driver,
    check: (_, trace, expected) => check(law, trace, field, expected[field]),
    calibrations: calibration(law, at, field, !model(cases[at])[field][0]),
  });
}
