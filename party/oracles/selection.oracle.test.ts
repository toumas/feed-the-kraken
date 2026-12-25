/**
 * This oracle owns how manual role selection ends. Once every seat has
 * confirmed, picks that match the role counts become the deal; picks that do
 * not are all cleared and everyone chooses again, and nobody is told which
 * role clashed. It owns picksDealt and confirmPick.
 *
 * ```ts
 * actor.send({type:"CONFIRM_ROLE",playerId:"p4"}) // → dealt when the picks match the counts
 * actor.send({type:"CONFIRM_ROLE",playerId:"p4"}) // → every pick cleared, still selecting, unmatched
 * ```
 *
 * Why not tell a player their role is taken? Picks are hidden, and a phone
 * face-up on the table saying "Cult Leader is taken" shows the table what
 * that player tried to choose.
 * For every round where every seat confirms, matching picks are dealt as
 * picked, and any other picks clear every selection, keep the voyage in role
 * selection and mark it unmatched until the deal.
 * For every round still open, the confirmed picks stay as they are.
 * Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-17: re-pick when
 * the confirmed picks do not match.
 *
 * Five seats with the counts set to three Sailors, a Pirate and the Cult
 * Leader. Each round every seat picks once in seat order, and the first
 * `confirms` seats confirm; only the last round may stay open. Picks are
 * drawn half the time as a shuffle of the counts so matches are common.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { Role } from "../../app/types";
import {
  actorFailure,
  calibration,
  check,
  histories,
  id,
  voyage,
} from "./voyage";

const SEATS = 5;
const counts: Role[] = ["SAILOR", "SAILOR", "SAILOR", "PIRATE", "CULT_LEADER"];
const any = fc.constantFrom<Role>("SAILOR", "PIRATE", "CULT_LEADER", "CULTIST");
const picks = fc.oneof(
  fc.shuffledSubarray(counts, { minLength: SEATS, maxLength: SEATS }),
  fc.array(any, { minLength: SEATS, maxLength: SEATS }),
);
const arbitrary = fc.record({
  rounds: fc.array(picks, { minLength: 1, maxLength: 3 }),
  // How many seats confirm in the last round.
  confirms: fc.integer({ min: 0, max: SEATS }),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;
const clash: Role[] = [
  "CULT_LEADER",
  "CULT_LEADER",
  "SAILOR",
  "SAILOR",
  "PIRATE",
];
const cases: Record<string, History> = {
  matched: { rounds: [[...counts]], confirms: SEATS },
  unmatched: { rounds: [clash], confirms: SEATS },
  repicked: { rounds: [clash, [...counts].reverse()], confirms: SEATS },
  open: { rounds: [clash, [...counts]], confirms: 3 },
};
const matches = (roles: Role[]) =>
  [...roles].sort().join() === [...counts].sort().join();

// The record after each round: the voyage's state, the selection state, the
// selections, the unmatched mark and the deal.
function predict({ rounds, confirms }: History) {
  const records: unknown[] = [];
  let unmatched = false;
  for (const [r, roles] of rounds.entries()) {
    const last = r === rounds.length - 1;
    const confirmed = last ? confirms : SEATS;
    if (confirmed < SEATS) {
      const selections = Object.fromEntries(
        roles.map((role, s) => [id(s), { role, confirmed: s < confirmed }]),
      );
      records.push(["selecting", "SELECTING", selections, unmatched, null]);
      break;
    }
    if (matches(roles)) {
      const deal = Object.fromEntries(roles.map((role, s) => [id(s), role]));
      records.push(["dealt", "COMPLETED", undefined, unmatched, deal]);
      break;
    }
    unmatched = true;
    records.push(["selecting", "SELECTING", {}, true, null]);
  }
  return records;
}

for (const [field, statement, authority] of [
  [
    "round",
    "For every round where every seat confirms, matching picks are dealt as picked, and any other picks clear every selection, keep the voyage in role selection and mark it unmatched until the deal; for every open round the confirmed picks stay.",
    "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-17: re-pick when the confirmed picks do not match; nobody is told which role clashed. Before it, unmatched picks cancelled the voyage (party/machine/gameMachine.ts, cancelRoleSelectionInvalid).",
  ],
  [
    "error",
    "For every sequence of picks no event throws.",
    "party/machine/gameMachine.test.ts, manual role selection",
  ],
] as const) {
  const law = `selection-${field}`;
  oracleProperty<History, unknown[]>({
    id: law,
    owns: [
      "party/machine/gameMachine.ts#picksDealt",
      "party/machine/gameMachine.ts#confirmPick",
      "party/machine/gameMachine.ts#dealSelectedRoles",
    ],
    law: {
      statement,
      authority,
      limits:
        "Five seats with counts of three Sailors, a Pirate and the Cult Leader; each seat picks once per round and confirms in seat order. Changing a confirmed pick and the host's cancel are not driven.",
    },
    histories: histories(arbitrary, cases),
    reached: ({ rounds, confirms }) => {
      const reached = new Set<string>();
      for (const [r, roles] of rounds.entries()) {
        if (r === rounds.length - 1 && confirms < SEATS) {
          if (r > 0) reached.add("open");
          break;
        }
        if (matches(roles)) {
          reached.add(r > 0 ? "repicked" : "matched");
          break;
        }
        reached.add("unmatched");
      }
      return [...reached];
    },
    model: (history) => (field === "round" ? predict(history) : []),
    driver({ rounds, confirms }, observe) {
      voyage(
        SEATS,
        true,
        observe,
        (actor) => {
          const snapshot = () => actor.getSnapshot();
          for (const [r, roles] of rounds.entries()) {
            const confirmed = r === rounds.length - 1 ? confirms : SEATS;
            roles.forEach((role, s) => {
              actor.send({ type: "SELECT_ROLE", playerId: id(s), role });
              if (s < confirmed)
                actor.send({ type: "CONFIRM_ROLE", playerId: id(s) });
            });
            const c = snapshot().context;
            const status = c.roleSelectionStatus;
            const dealt = snapshot().matches({ playing: "idle" });
            observe("round", [
              dealt
                ? "dealt"
                : snapshot().matches({ playing: "roleSelection" })
                  ? "selecting"
                  : "other",
              status?.state,
              dealt ? undefined : status?.selections,
              status?.unmatched === true,
              dealt ? c.assignments : null,
            ]);
            if (dealt || confirmed < SEATS) break;
          }
        },
        0.25,
        false,
        id,
        { SAILOR: 3, PIRATE: 1, CULT_LEADER: 1, CULTIST: 0 },
      );
    },
    check: (_, trace, expected) =>
      field === "error"
        ? check(law, trace, "error", [])
        : check(law, trace, field, expected),
    calibrations:
      field === "error"
        ? actorFailure(law, "unmatched")
        : calibration(law, "unmatched", "round", []),
  });
}
