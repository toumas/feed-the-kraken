/**
 * This oracle owns conversion eligibility and the leader's choice in gameMachine
 * and conversion-targets.ts. It checks each choice and the timed result.
 *
 * actor.send({type:"SUBMIT_CONVERSION_ACTION",playerId:"p0",action:"PICK_PLAYER",targetId:"p1"})
 * // → p1 selected when p0 leads and p1 is eligible
 * // → choice unchanged when p0 does not lead
 * clock.increment(31000) // → chosen target or an eligible fallback
 *
 * Why can a Cultist be converted? The original Cultist can learn the leader's
 * identity once. For every ritual, an original Cultist is eligible until
 * converted, subject to normal exclusions (original-cultist.test.ts).
 * For every pick, the leader, eliminated, protected and previously converted
 * seats are excluded (app/utils/conversion-targets.ts).
 * For every active ritual, only the leader can change the choice.
 * Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-12: ignore other picks.
 * For every completed ritual with a living leader, the choice wins or the
 * timer picks an eligible target (party/conversion.test.ts, timer cases).
 * For every valid sequence no event throws. The eligibility helper also
 * accepts missing role maps or conversion history (app/types.ts, LobbyState).
 * Only totality is checked when those records are incomplete.
 *
 * The model subtracts unavailable seats from the original roster. A manual
 * eleven-seat deal makes roles known without reading production. Vary picks
 * and random draws, accepting any eligible fallback. The actor events carry
 * player IDs. Connection authentication and quiz scoring are separate.
 */
import { oracleProperty, violation } from "@tanstack/oracles";
import * as fc from "fast-check";
import { isEligibleConversionTarget } from "../../app/utils/conversion-targets";
import type { Role } from "../machine/types";
import {
  actorFailure,
  calibration,
  check,
  decision,
  histories,
  id,
  voyage,
} from "./voyage";

const seat = fc.integer({ min: 0, max: 10 });
const arbitrary = fc.record({
  first: fc.integer({ min: 1, max: 8 }),
  picks: fc.array(fc.tuple(seat, seat), { maxLength: 8 }),
  draw: fc.integer({ min: 0, max: 99 }),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;
const cases: Record<string, History> = {
  valid: { first: 1, picks: [[0, 2]], draw: 0 },
  sameTarget: {
    first: 1,
    picks: [
      [0, 2],
      [4, 2],
    ],
    draw: 0,
  },
  override: {
    first: 1,
    picks: [
      [0, 2],
      [4, 3],
    ],
    draw: 0,
  },
  outsider: { first: 2, picks: [[3, 1]], draw: 99 },
  fallback: { first: 1, picks: [], draw: 99 },
  forbidden: {
    first: 1,
    picks: [
      [0, 0],
      [0, 9],
      [0, 10],
      [0, 1],
    ],
    draw: 0,
  },
  original: { first: 3, picks: [[0, 1]], draw: 50 },
  revised: {
    first: 8,
    picks: [
      [0, 1],
      [0, 2],
    ],
    draw: 25,
  },
};
const roles: Role[] = [
  "CULT_LEADER",
  "CULTIST",
  ...Array(5).fill("SAILOR"),
  ...Array(4).fill("PIRATE"),
];
// Seats 9 and 10 are eliminated and protected respectively. Retain the
// last authorized pick even when subsequent events name ineligible targets.
function predict({ first, picks }: History) {
  const eligible = new Set([1, 2, 3, 4, 5, 6, 7, 8]);
  eligible.delete(first);
  let choice: string | null = null;
  const choices = picks.map(([sender, target]) => {
    if (sender === 0 && eligible.has(target)) choice = id(target);
    return choice;
  });
  return { choices, allowed: choice ? [choice] : Array.from(eligible, id) };
}
for (const [field, statement, authority] of [
  [
    "eligible",
    "For every leader pick only eligible targets may replace the choice.",
    "app/utils/conversion-targets.ts",
  ],
  [
    "original",
    "For every original Cultist eligibility ends after one conversion.",
    "party/machine/original-cultist.test.ts:10",
  ],
  [
    "leader",
    "For every active ritual only the leader can change the choice.",
    `${decision}Ignore picks by non-leaders.`,
  ],
  [
    "result",
    "For every completion honor the choice or use an eligible fallback.",
    "party/conversion.test.ts:269-345",
  ],
  [
    "error",
    "For every valid ritual or typed eligibility lookup no call throws.",
    "party/conversion.test.ts and app/types.ts:31-52",
  ],
] as const) {
  const law = `conversion-${field}`;
  oracleProperty<History, ReturnType<typeof predict>>({
    id: law,
    owns: ["app/utils/conversion-targets.ts#isEligibleConversionTarget"],
    law: {
      statement,
      authority,
      limits:
        "Two rounds, eleven seats with a living leader. Partial lobby records checked only for errors.",
    },
    histories: histories(arbitrary, cases),
    reached: ({ picks, first }, _, { choices }) => {
      const reached = new Set<string>();
      if (!choices.at(-1)) reached.add("fallback");
      picks.forEach(([sender, target], i) => {
        const prior = choices[i - 1];
        if (sender !== 0) {
          reached.add(
            !prior
              ? "outsider"
              : prior === id(target)
                ? "sameTarget"
                : "override",
          );
        } else if (target === 0 || target === first || target >= 9)
          reached.add("forbidden");
        else {
          reached.add("valid");
          if (target === 1) reached.add("original");
          if (prior && prior !== id(target)) reached.add("revised");
        }
      });
      return reached;
    },
    model: predict,
    driver({ first, picks, draw }, observe) {
      voyage(
        11,
        true,
        observe,
        (actor, clock) => {
          roles.forEach((role, i) => {
            actor.send({ type: "SELECT_ROLE", playerId: id(i), role });
            actor.send({ type: "CONFIRM_ROLE", playerId: id(i) });
          });
          // A lobby can be read before the deal or before conversion history
          // is available. Vary each optional record independently.
          if (field === "error") {
            const player = actor.getSnapshot().context.players[first];
            for (const assignments of [
              undefined,
              { [player.id]: "CULTIST" as const },
            ]) {
              for (const originalRoles of [
                undefined,
                { [player.id]: "CULTIST" as const },
              ]) {
                for (const convertedPlayerIds of [undefined, [], [player.id]]) {
                  observe(
                    "lookup",
                    isEligibleConversionTarget(
                      { assignments, originalRoles, convertedPlayerIds },
                      player,
                    ),
                  );
                }
              }
            }
          }
          actor.send({ type: "DENIAL_OF_COMMAND", playerId: id(9) });
          actor.send({
            type: "CABIN_SEARCH_REQUEST",
            playerId: id(0),
            targetPlayerId: id(10),
          });
          actor.send({
            type: "CABIN_SEARCH_RESPONSE",
            playerId: id(10),
            searcherId: id(0),
            confirmed: true,
          });
          const begin = () => {
            actor.send({ type: "START_CONVERSION", initiatorId: id(0) });
            for (let i = 1; i <= 10; i++)
              if (i !== 9)
                actor.send({
                  type: "RESPOND_CONVERSION",
                  playerId: id(i),
                  accept: true,
                });
          };
          const context = () => actor.getSnapshot().context;
          const pick = (sender: number, target: number) =>
            actor.send({
              type: "SUBMIT_CONVERSION_ACTION",
              playerId: id(sender),
              action: "PICK_PLAYER",
              targetId: id(target),
            });
          begin();
          pick(0, first);
          clock.increment(31000);
          observe("first", context().convertedPlayerIds);
          begin();
          for (const [sender, target] of picks) {
            pick(sender, target);
            observe("choice", context().conversionStatus?.round?.leaderChoice);
          }
          clock.increment(31000);
          const c = context();
          const result = c.conversionStatus?.round?.result?.convertedPlayerId;
          observe("result", result);
          observe("record", [
            c.convertedPlayerIds,
            c.conversionCount,
            c.conversionStatus?.state,
            result && c.assignments?.[result],
          ]);
        },
        draw / 100,
      );
    },
    check: ({ first, picks }, trace, { choices, allowed }) => {
      const errors = check(law, trace, "error", []);
      if (errors.kind === "violation" || field === "error") return errors;
      if (field === "result") {
        const result = trace.find((t) => t.checkpoint === "result")?.value;
        if (typeof result !== "string" || !allowed.includes(result))
          return violation(
            "result",
            `expected one of ${allowed}, got ${result}`,
            law,
          );
        return check(law, trace, "record", [
          [[id(first), result], 2, "COMPLETED", "CULTIST"],
        ]);
      }
      if (field === "original") {
        const initial = check(law, trace, "first", [[id(first)]]);
        if (initial.kind === "violation") return initial;
      }
      const applies = (i: number) =>
        field === "leader"
          ? picks[i][0] !== 0
          : picks[i][0] === 0 &&
            (field === "original" ? picks[i][1] === 1 : picks[i][1] !== 1);
      const actual = trace
        .filter((t) => t.checkpoint === "choice")
        .filter((_, i) => applies(i));
      return check(
        law,
        actual,
        "choice",
        choices.filter((_, i) => applies(i)),
      );
    },
    calibrations:
      field === "error"
        ? actorFailure(law, "valid")
        : calibration(
            law,
            field === "leader"
              ? "sameTarget"
              : field === "original"
                ? "original"
                : "valid",
            field === "result" ? "result" : "choice",
            "p0",
          ),
  });
}
