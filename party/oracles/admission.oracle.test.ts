/**
 * This oracle owns admission and manual reset in gameMachine. Each join
 * must preserve the roster and deal, and each reset must leave an unfinished
 * deal playable.
 *
 * actor.send({type:"JOIN_LOBBY",playerId:"new",playerName:"New",playerPhoto:null}) // → no change after start
 * actor.send({type:"RESET_GAME"}) // → still selecting when the deal is unfinished
 *
 * Why check a selection after reset? A stale SELECTING screen can survive
 * even after the actor stops accepting choices.
 * For every started voyage, a late player cannot enter (admission.test.ts).
 * For every returning player, the same seat comes online with the same role
 * (admission.test.ts, reconnect).
 * For every incomplete deal, reset is ignored and the next selection works.
 * Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-12: ignore reset
 * until roles are finalized.
 * For every valid sequence, events complete without actor errors.
 *
 * An ordered roster predicts membership. Compare assignments and reservations
 * across events because automatic deals may shuffle freely. Vary repeated
 * joins, drops and resets at 5–12 seats. Socket identity and profile edits
 * belong to the transport and are outside the actor contract.
 */
import { differs, oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import {
  actorFailure,
  calibration,
  check,
  decision,
  histories,
  id,
  join,
  voyage,
} from "./voyage";

const arbitrary = fc.record({
  size: fc.integer({ min: 5, max: 12 }),
  manual: fc.boolean(),
  seat: fc.nat(11),
  events: fc.array(fc.constantFrom("late", "return", "reset"), {
    minLength: 1,
    maxLength: 10,
  }),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;
const cases: Record<string, History> = {
  automatic: {
    size: 5,
    manual: false,
    seat: 0,
    events: ["late", "return", "reset"],
  },
  selecting: { size: 5, manual: true, seat: 1, events: ["late", "return"] },
  reset: { size: 5, manual: true, seat: 1, events: ["reset"] },
  reserved: {
    size: 12,
    manual: true,
    seat: 11,
    events: ["return", "reset", "reset", "late"],
  },
};
for (const [field, statement, authority] of [
  [
    "late",
    "For every voyage an unknown join preserves the roster and deal.",
    "party/machine/admission.test.ts:31",
  ],
  [
    "return",
    "For every reconnection the original seat is online and the deal is unchanged.",
    "party/machine/admission.test.ts:62",
  ],
  [
    "reset",
    "For every incomplete manual deal reset is ignored and selection remains usable.",
    `${decision}Ignore reset until roles are finalized.`,
  ],
  [
    "error",
    "For every valid admission sequence no event throws.",
    "party/machine/admission.test.ts",
  ],
] as const) {
  const law = `admission-${field}`;
  oracleProperty<History, unknown[]>({
    id: law,
    owns: [
      "party/machine/gameMachine.ts#isExistingPlayer",
      "party/machine/gameMachine.ts#hasInitialGameState",
    ],
    law: {
      statement,
      authority,
      limits: "5–12 seats, stable IDs, no profile edits.",
    },
    histories: histories(arbitrary, cases),
    reached: ({ manual, events }) => [
      ...(!manual ? ["automatic"] : ["selecting"]),
      ...(manual && events.includes("reset") ? ["reset"] : []),
      ...(manual && events.slice(1).includes("reset") ? ["reserved"] : []),
    ],
    model: ({ events, size, manual }) =>
      events
        .filter((e) => (field === "reset" ? manual : e === field))
        .map(() =>
          field === "reset"
            ? [true, "SELECTING", "SAILOR"]
            : Array.from({ length: size }, (_, i) => [id(i), true]),
        ),
    driver({ events, seat, size, manual }, observe) {
      voyage(size, manual, observe, (actor) => {
        const playerId = id(seat % size);
        const snapshot = () => actor.getSnapshot();
        const deal = () => {
          const {
            assignments,
            originalRoles,
            roleCounts,
            roleSelectionStatus,
          } = snapshot().context;
          return {
            assignments,
            originalRoles,
            roleCounts,
            roleSelectionStatus,
          };
        };
        for (const event of events) {
          if (event === "return")
            actor.send({ type: "PLAYER_DISCONNECTED", playerId });
          if (event === field) observe("before", deal());
          if (event === "reset")
            actor.send({ type: "RESET_GAME", playerId: id(0) });
          else actor.send(join(event === "late" ? "late" : playerId));
          if (event === field) observe("after", deal());
          if (manual) {
            actor.send({ type: "SELECT_ROLE", playerId, role: "SAILOR" });
            const status = snapshot().context.roleSelectionStatus;
            observe("reset", [
              snapshot().matches({ playing: "roleSelection" }),
              status?.state,
              status?.selections[playerId]?.role,
            ]);
          }
          if (event !== "reset")
            observe(
              event,
              snapshot().context.players.map((p) => [p.id, p.isOnline]),
            );
        }
      });
    },
    check: (_, trace, expected) => {
      const values = (key: string) =>
        trace.filter((t) => t.checkpoint === key).map((t) => t.value);
      const difference = differs(
        "deal",
        law,
        values("after"),
        values("before"),
      );
      return difference ?? check(law, trace, field, expected);
    },
    calibrations:
      field === "error"
        ? actorFailure(law, "automatic")
        : calibration(
            law,
            field === "reset" ? "selecting" : "automatic",
            field,
            [],
          ),
  });
}
