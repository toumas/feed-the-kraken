/**
 * This oracle owns conversion eligibility and the leader's choice in gameMachine
 * and conversion-targets.ts. It checks each choice and the timed result.
 *
 * ```ts
 * actor.send({type:"SUBMIT_CONVERSION_ACTION",playerId:"p0",action:"PICK_PLAYER",targetId:"p1"})
 * // → p1 selected when p0 leads and p1 is eligible
 * // → choice unchanged when p0 does not lead
 * clock.increment(31000) // → chosen target or an eligible fallback
 * ```
 *
 * Why can a Cultist be converted? The original Cultist can learn the leader's
 * identity once. For every ritual, an original Cultist is eligible until
 * converted, subject to normal exclusions (original-cultist.test.ts).
 * For every pick, the leader, eliminated, protected and previously converted
 * seats are excluded (app/utils/conversion-targets.ts).
 * For every active ritual, only the leader can change the choice, and only
 * while still in the game. Decision by Tuomas Ukkola (GitHub tuk-solita),
 * 2026-12-12: ignore other picks; 2026-12-18: nothing an eliminated player
 * sends changes the game.
 * For every completed ritual with a living leader, the choice wins or the
 * timer picks an eligible target (party/conversion.test.ts, timer cases).
 * With the leader eliminated or gone from the voyage it converts nobody, and
 * still counts. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24:
 * a leader who left counts as an eliminated one.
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
  leader: fc.integer({ min: 0, max: 8 }),
  initiator: fc.integer({ min: 0, max: 10 }).filter((seat) => seat !== 9),
  dead: fc.boolean(),
  // A leader who is gone left the voyage instead of being eliminated.
  left: fc.boolean(),
  // Before the second round every eligible seat is eliminated.
  empty: fc.boolean(),
  first: fc.integer({ min: 1, max: 8 }),
  picks: fc.array(fc.tuple(seat, seat), { maxLength: 8 }),
  draw: fc.integer({ min: 0, max: 99 }),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;
const at = {
  leader: 0,
  initiator: 0,
  dead: false,
  left: false,
  empty: false,
};
const cases: Record<string, History> = {
  valid: { ...at, first: 1, picks: [[0, 2]], draw: 0 },
  sameTarget: {
    ...at,
    first: 1,
    picks: [
      [0, 2],
      [4, 2],
    ],
    draw: 0,
  },
  override: {
    ...at,
    first: 1,
    picks: [
      [0, 2],
      [4, 3],
    ],
    draw: 0,
  },
  outsider: { ...at, first: 2, picks: [[3, 1]], draw: 99 },
  fallback: { ...at, first: 1, picks: [], draw: 99 },
  forbidden: {
    ...at,
    first: 1,
    picks: [
      [0, 0],
      [0, 9],
      [0, 10],
      [0, 1],
    ],
    draw: 0,
  },
  original: { ...at, first: 3, picks: [[0, 1]], draw: 50 },
  revised: {
    ...at,
    first: 8,
    picks: [
      [0, 1],
      [0, 2],
    ],
    draw: 25,
  },
  // The leader sits elsewhere and another seat starts the ritual, so a pick
  // from seat 0 or from the initiator is not the leader's.
  moved: {
    ...at,
    leader: 4,
    initiator: 2,
    dead: false,
    empty: false,
    first: 1,
    picks: [
      [0, 3],
      [2, 5],
      [4, 3],
    ],
    draw: 0,
  },
  swapped: {
    ...at,
    leader: 1,
    initiator: 0,
    dead: false,
    empty: false,
    first: 2,
    picks: [[1, 0]],
    draw: 50,
  },
  delegated: {
    ...at,
    initiator: 3,
    first: 1,
    picks: [
      [3, 4],
      [0, 2],
    ],
    draw: 0,
  },
  // The leader left the voyage: the ritual runs and converts nobody.
  left: {
    ...at,
    leader: 0,
    initiator: 3,
    dead: true,
    left: true,
    first: 1,
    picks: [[0, 2]],
    draw: 0,
  },
  dead: {
    ...at,
    leader: 2,
    initiator: 2,
    dead: true,
    empty: false,
    first: 1,
    picks: [],
    draw: 0,
  },
  empty: {
    ...at,
    initiator: 3,
    empty: true,
    first: 1,
    picks: [[0, 4]],
    draw: 0,
  },
};
const deal: Role[] = [
  "CULT_LEADER",
  "CULTIST",
  ...Array(5).fill("SAILOR"),
  ...Array(4).fill("PIRATE"),
];
// The leader's seat takes the leader's role and gives its own to seat 0.
function layout({ leader, first }: History) {
  const roles = [...deal];
  [roles[0], roles[leader]] = [roles[leader], roles[0]];
  const living = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((s) => s !== leader);
  return {
    roles,
    cultist: roles.indexOf("CULTIST"),
    converted: living[first - 1],
  };
}
// The seats a living leader may convert in the second round.
function targets({ leader, dead, empty, ...rest }: History) {
  const { converted } = layout({ leader, dead, empty, ...rest });
  if (empty && !dead) return [];
  return [0, 1, 2, 3, 4, 5, 6, 7, 8].filter(
    (s) => s !== leader && s !== converted,
  );
}
// Seats 9 and 10 are eliminated and protected respectively. Retain the
// last authorized pick even when subsequent events name ineligible targets.
// With the leader eliminated or gone from the voyage, or nobody eligible,
// nobody is converted, and such a leader's picks change nothing.
function predict(history: History) {
  const { leader, picks, dead } = history;
  const eligible = new Set(targets(history));
  let choice: string | null = null;
  const choices = picks.map(([sender, target]) => {
    if (sender === leader && !dead && eligible.has(target)) choice = id(target);
    return choice;
  });
  return {
    choices,
    allowed: (dead || eligible.size === 0
      ? [null]
      : choice
        ? [choice]
        : Array.from(eligible, id)) as Array<string | null>,
  };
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
    "For every active ritual only the leader, while still in the game, can change the choice.",
    `${decision}Ignore picks by non-leaders. Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: an eliminated player is out of the game, and nothing they send changes it.`,
  ],
  [
    "result",
    "For every completion honor the choice or use an eligible fallback and show it as the choice, convert nobody but use up a conversion once the leader is eliminated or has left the voyage or when no one is eligible, and with no answers list nobody as correct.",
    "party/conversion.test.ts:269-345 and party/cult_uprising_denial.test.ts:43. " +
      `${decision.replace("2026-12-12", "2026-12-17")}A ritual starts under the limit even with no one to convert, and still counts, as does one whose leader is eliminated. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: a leader who left the voyage counts as an eliminated one.`,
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
    owns: [
      "party/machine/gameMachine.ts#gameMachine",
      "app/utils/conversion-targets.ts#isEligibleConversionTarget",
      "party/machine/gameMachine.ts#pickConversionTarget",
      "party/machine/gameMachine.ts#submitConversionAction",
      "party/machine/gameMachine.ts#completeConversion",
    ],
    law: {
      statement,
      authority,
      limits:
        "Two rounds, eleven seats; the leader may be eliminated or leave before the second. Choices are checked only while the leader lives. Partial lobby records checked only for errors.",
    },
    histories: histories(arbitrary, cases),
    reached: (history, _, { choices }) => {
      const { leader, initiator, dead, picks } = history;
      const { cultist, converted } = layout(history);
      const reached = new Set<string>();
      if (dead) reached.add(history.left ? "left" : "dead");
      else if (history.empty) reached.add("empty");
      else if (!choices.at(-1)) reached.add("fallback");
      if (leader !== 0) reached.add("moved");
      if (cultist !== 1) reached.add("swapped");
      if (initiator !== leader) reached.add("delegated");
      picks.forEach(([sender, target], i) => {
        const prior = choices[i - 1];
        if (sender !== leader) {
          reached.add(
            !prior
              ? "outsider"
              : prior === id(target)
                ? "sameTarget"
                : "override",
          );
        } else if (target === leader || target === converted || target >= 9)
          reached.add("forbidden");
        else {
          reached.add("valid");
          if (target === cultist) reached.add("original");
          if (prior && prior !== id(target)) reached.add("revised");
        }
      });
      return reached;
    },
    model: predict,
    driver(history, observe) {
      const { leader, initiator, dead, picks, draw } = history;
      const { roles, converted } = layout(history);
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
            const player = actor.getSnapshot().context.players[converted];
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
          const begin = (starter: number, out: number[]) => {
            actor.send({ type: "START_CONVERSION", initiatorId: id(starter) });
            for (let i = 0; i <= 10; i++)
              if (i !== starter && !out.includes(i))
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
          begin(initiator, [9]);
          pick(leader, converted);
          clock.increment(31000);
          observe("first", context().convertedPlayerIds);
          if (dead) {
            actor.send({
              type: history.left ? "LEAVE_LOBBY" : "DENIAL_OF_COMMAND",
              playerId: id(leader),
            });
            begin(initiator === leader ? 10 : initiator, [9, leader]);
          } else if (history.empty) {
            const out = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter(
              (s) => s !== leader && s !== converted,
            );
            for (const s of out)
              actor.send({ type: "DENIAL_OF_COMMAND", playerId: id(s) });
            begin(out.includes(initiator) ? leader : initiator, [9, ...out]);
          } else begin(initiator, [9]);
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
            c.conversionStatus?.round?.leaderChoice,
            c.conversionStatus?.round?.result?.correctAnswers,
          ]);
        },
        draw / 100,
      );
    },
    check: (history, trace, { choices, allowed }) => {
      const { leader, dead, picks } = history;
      const { cultist, converted } = layout(history);
      const errors = check(law, trace, "error", []);
      if (errors.kind === "violation" || field === "error") return errors;
      if (field === "result") {
        const result = trace.find((t) => t.checkpoint === "result")?.value;
        if (allowed[0] === null)
          return check(law, trace, "record", [
            [[id(converted)], 2, "COMPLETED", null, null, []],
          ]);
        if (typeof result !== "string" || !allowed.includes(result))
          return violation(
            "result",
            `expected one of ${allowed}, got ${result}`,
            law,
          );
        return check(law, trace, "record", [
          [[id(converted), result], 2, "COMPLETED", "CULTIST", result, []],
        ]);
      }
      if (field === "original") {
        const initial = check(law, trace, "first", [[id(converted)]]);
        if (initial.kind === "violation") return initial;
      }
      const applies = (i: number) =>
        field === "leader"
          ? picks[i][0] !== leader
          : !dead &&
            picks[i][0] === leader &&
            (field === "original"
              ? picks[i][1] === cultist
              : picks[i][1] !== cultist);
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
