/**
 * This oracle owns cabin claims and readiness in gameMachine and cabin-claims.ts.
 * After each setup event, the public snapshot must reflect all reservations.
 *
 * actor.send({type:"CLAIM_CULT_CABIN_SEARCH_ROLE",playerId:"p1",role:"CREW"}) // → shared Crew
 * actor.send({type:"PLAYER_DISCONNECTED",playerId:"p4"}) // → ACTIVE when only p4 was missing and officers are present
 *
 * Why can the last disconnect start a search? Only online survivors owe
 * claims, but an offline officer keeps their reservation.
 * For every setup, Crew can repeat and competing officer claims cancel
 * (party/cult_cabin_search.test.ts, multiple claims).
 * For every change, the latest role replaces the old one (same suite, change role).
 * For every setup, a complete valid distribution starts immediately, even
 * after a disconnect. Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-12:
 * reevaluate on disconnect and retain existing claims.
 * For every valid sequence the actor must process events without errors.
 *
 * A map of reservations and a set of online survivors predict each prefix.
 * We observe status and claims until setup ends. Five seats suffice to vary
 * all three officers and two Crew. Quiz results and transport are separate.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { createActor } from "xstate";
import { gameMachine } from "../machine/gameMachine";
import type { CabinRole } from "../machine/types";
import {
  actorFailure,
  calibration,
  check,
  decision,
  histories,
  id,
  voyage,
} from "./voyage";

const roles = ["CAPTAIN", "NAVIGATOR", "LIEUTENANT", "CREW"] as const;
const arbitrary = fc.array(
  fc.tuple(
    fc.integer({ min: 0, max: 4 }),
    fc.constantFrom(...roles, "away" as const, "back" as const),
  ),
  { maxLength: 18 },
);
type History = Array<[number, CabinRole | "away" | "back"]>;
const officers: History = [
  [0, "CAPTAIN"],
  [1, "NAVIGATOR"],
  [2, "LIEUTENANT"],
];
const ready: History = [...officers, [3, "CREW"]];
const cases: Record<string, History> = {
  crew: [...ready, [4, "CREW"]],
  last: [...ready, [4, "away"]],
  early: [...officers, [4, "away"], [3, "CREW"]],
  reserved: [...officers, [1, "away"], [3, "CREW"], [4, "CREW"]],
  changed: [[0, "CREW"], ...ready, [4, "CREW"]],
  repeat: [
    [0, "CAPTAIN"],
    [0, "CAPTAIN"],
  ],
  captain: [
    [0, "CAPTAIN"],
    [1, "CAPTAIN"],
  ],
  lieutenant: [
    [2, "LIEUTENANT"],
    [4, "LIEUTENANT"],
  ],
  conflict: [
    [1, "NAVIGATOR"],
    [2, "NAVIGATOR"],
  ],
  missing: [
    [0, "CREW"],
    [1, "CREW"],
    [2, "CREW"],
    [3, "CREW"],
    [4, "CREW"],
  ],
  returned: [[4, "away"], [4, "back"], ...ready],
};
// Reduce to legal events using the plan alone. Never send a claim from an
// offline seat or issue another setup command after completion.
function plan(history: History) {
  const online = new Set([0, 1, 2, 3, 4]);
  const claims = new Map<string, CabinRole>();
  const steps = [];
  for (const [seat, action] of history) {
    const playerId = id(seat);
    if (action === "back") online.add(seat);
    else if (action === "away") online.delete(seat);
    else if (online.has(seat)) claims.set(playerId, action);
    else continue;
    const held = [...claims.values()].filter((r) => r !== "CREW");
    const duplicate = new Set(held).size !== held.length;
    const waiting = [...online].some((i) => !claims.has(id(i)));
    const phase = duplicate
      ? "CANCELLED"
      : waiting
        ? "SETUP"
        : held.length === 3
          ? "ACTIVE"
          : "CANCELLED";
    steps.push({
      playerId,
      action,
      claims: Object.fromEntries(claims),
      phase: [
        phase,
        phase === "ACTIVE"
          ? "active"
          : phase === "CANCELLED"
            ? "idle"
            : "setup",
      ],
      duplicate,
    });
    if (phase !== "SETUP") break;
  }
  return steps;
}
for (const [field, statement, authority, wrong] of [
  [
    "duplicate",
    "For every setup, competing officer claims cancel and Crew can repeat.",
    "party/cult_cabin_search.test.ts:69-97",
    true,
  ],
  [
    "claims",
    "For every claimant only their latest role is reserved.",
    "party/cult_cabin_search.test.ts:169",
    {},
  ],
  [
    "phase",
    "For every setup, resolve complete claims immediately, retaining offline reservations.",
    decision +
      "Disconnecting the last unclaimed player advances a valid distribution.",
    "SETUP",
  ],
  [
    "errors",
    "For every valid setup sequence no event throws.",
    "party/cult_cabin_search.test.ts:48-192",
    "failure",
  ],
] as const) {
  const law = `cabin-${field}`;
  const checkpoint = field === "errors" ? "error" : field;
  oracleProperty<History, unknown[]>({
    id: law,
    owns: [
      "party/machine/cabin-claims.ts",
      "party/machine/gameMachine.ts#cabinSearchActive",
      "party/machine/gameMachine.ts#cabinSearchCancelled",
    ],
    law: {
      statement,
      authority,
      limits: "Five players during setup, excluding quiz answers.",
    },
    histories: histories(arbitrary, cases),
    reached: (history) => {
      const reached = new Set<string>();
      const steps = plan(history);
      const away = new Set<string>();
      for (const [index, step] of steps.entries()) {
        const { playerId, action, claims, duplicate, phase } = step;
        const prior = steps[index - 1]?.claims[playerId];
        if (action === "away") {
          away.add(playerId);
          if (prior) reached.add("reserved");
          if (phase[0] === "ACTIVE") reached.add("last");
        } else if (action === "back") {
          if (away.delete(playerId)) reached.add("returned");
        } else {
          if (prior) reached.add(prior === action ? "repeat" : "changed");
          if (duplicate)
            reached.add(
              action === "NAVIGATOR" ? "conflict" : action.toLowerCase(),
            );
          if (phase[0] === "ACTIVE" && away.size) reached.add("early");
          if (Object.values(claims).filter((r) => r === "CREW").length >= 2)
            reached.add("crew");
        }
        if (!duplicate && phase[0] === "CANCELLED") reached.add("missing");
      }
      return reached;
    },
    model: (h) =>
      field === "errors" ? [] : plan(h).map((step) => step[field]),
    driver(h, observe) {
      voyage(5, false, observe, (actor) => {
        actor.send({ type: "START_CULT_CABIN_SEARCH", initiatorId: id(0) });
        if (field === "errors") {
          const saved = actor.getPersistedSnapshot() as ReturnType<
            typeof actor.getPersistedSnapshot
          > & {
            context: typeof actor.getSnapshot extends never
              ? never
              : Record<string, unknown>;
          };
          const restored = createActor(gameMachine, {
            snapshot: {
              ...saved,
              context: { ...saved.context, cabinSearchStatus: undefined },
            } as typeof saved,
          });
          restored.subscribe({
            error: (error) => observe("error", String(error)),
          });
          try {
            restored.start();
            restored.send({
              type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
              playerId: id(0),
              role: "CAPTAIN",
            });
          } finally {
            restored.stop();
          }
        }
        for (const { playerId, action } of plan(h)) {
          if (action === "away" || action === "back")
            actor.send({
              type:
                action === "away"
                  ? "PLAYER_DISCONNECTED"
                  : "PLAYER_RECONNECTED",
              playerId,
            });
          else
            actor.send({
              type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
              playerId,
              role: action,
            });
          const status = actor.getSnapshot().context.cabinSearchStatus;
          const snapshot = actor.getSnapshot();
          const state = snapshot.matches({ playing: "idle" })
            ? "idle"
            : snapshot.matches({ playing: { cultCabinSearch: "active" } })
              ? "active"
              : snapshot.matches({ playing: { cultCabinSearch: "setup" } })
                ? "setup"
                : "unexpected";
          observe("phase", [status?.state, state]);
          observe("claims", status?.claims);
          observe(
            "duplicate",
            status?.state === "CANCELLED" &&
              status.cancellationReason === "errors.invalidRoleDistribution",
          );
        }
      });
    },
    check: (_, trace, expected) => check(law, trace, checkpoint, expected),
    calibrations:
      field === "errors"
        ? actorFailure(law, "crew")
        : calibration(law, "crew", checkpoint, wrong),
  });
}
