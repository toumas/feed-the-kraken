/**
 * This oracle owns cabin claims and readiness in gameMachine and cabin-claims.ts.
 * After each setup event, the public snapshot must reflect all reservations.
 *
 * ```ts
 * actor.send({type:"CLAIM_CULT_CABIN_SEARCH_ROLE",playerId:"p1",role:"CREW"}) // → shared Crew
 * actor.send({type:"PLAYER_DISCONNECTED",playerId:"p4"}) // → still SETUP when p4 has not claimed
 * ```
 *
 * Why does a dropped phone hold up the search? Every survivor owes a claim,
 * online or not, so the setup waits until they come back and claim; an
 * offline player keeps any claim they already made.
 * For every setup, Crew can repeat and competing officer claims cancel
 * (party/cult_cabin_search.test.ts, multiple claims).
 * For every change, the latest role replaces the old one (same suite, change role).
 * For every setup, a complete valid distribution starts immediately, and a
 * disconnect never starts it. Decision by Tuomas Ukkola (GitHub tuk-solita),
 * 2026-12-18: every ready check waits for offline players; claims are kept.
 * For every search that has started, a cancel or a new start changes
 * nothing: any player can cancel only during setup. Decision by Tuomas
 * Ukkola (GitHub tuk-solita), 2026-12-18: any player can cancel during the
 * ready check, and nobody once the action has begun. A cancel from an
 * eliminated player never changes anything. Decision by Tuomas Ukkola
 * (GitHub tuk-solita), 2026-12-18: an eliminated player is out of the game
 * and cannot cancel.
 * For every valid sequence the actor must process events without errors.
 *
 * A map of reservations and the survivors predict each prefix; the online
 * set only decides who can claim.
 * We observe status and claims until setup ends, and one cancel after the
 * search starts. An eliminated seat sends only cancels. Five seats suffice to vary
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
  join,
  voyage,
} from "./voyage";

const roles = ["CAPTAIN", "NAVIGATOR", "LIEUTENANT", "CREW"] as const;
type Action = CabinRole | "away" | "back" | "cancel";
type Steps = Array<[number, Action]>;
// `out` is a seat eliminated before the search starts.
type History = { out: number | null; steps: Steps };
const arbitrary: fc.Arbitrary<History> = fc.record({
  out: fc.option(fc.integer({ min: 0, max: 4 }), { nil: null }),
  steps: fc.array(
    fc.tuple(
      fc.integer({ min: 0, max: 4 }),
      fc.constantFrom<Action>(...roles, "away", "back", "cancel"),
    ),
    { maxLength: 18, size: "max" },
  ),
});
const officers: Steps = [
  [0, "CAPTAIN"],
  [1, "NAVIGATOR"],
  [2, "LIEUTENANT"],
];
const ready: Steps = [...officers, [3, "CREW"]];
const sequences: Record<string, Steps> = {
  crew: [...ready, [4, "CREW"]],
  last: [...ready, [4, "away"]],
  early: [...officers, [4, "away"], [3, "CREW"], [4, "back"], [4, "CREW"]],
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
  // The last claim completes the setup and duplicates an officer.
  closing: [...ready, [4, "LIEUTENANT"]],
  cancel: [...officers, [3, "cancel"]],
  // A cancel once the quiz runs: the search goes on.
  lateCancel: [...ready, [4, "CREW"], [2, "cancel"]],
};
const cases: Record<string, History> = {
  ...Object.fromEntries(
    Object.entries(sequences).map(([name, steps]) => [
      name,
      { out: null, steps },
    ]),
  ),
  eliminated: { out: 4, steps: ready },
  // An eliminated seat's claim is not sent; the four survivors decide.
  survivors: { out: 3, steps: [...officers, [4, "CREW"]] },
  // An eliminated seat's cancel changes nothing; the setup goes on.
  eliminatedCancel: {
    out: 4,
    steps: [
      [0, "CAPTAIN"],
      [4, "cancel"],
      [1, "NAVIGATOR"],
      [2, "LIEUTENANT"],
      [3, "CREW"],
    ],
  },
};
const invalid = "errors.invalidRoleDistribution";
// The seats still in the game, in order.
const living = ({ out }: History) =>
  [0, 1, 2, 3, 4].filter((seat) => seat !== out);
type PlanStep = {
  playerId: string;
  action: Action;
  claims: Record<string, CabinRole>;
  phase: [string, string];
  duplicate: boolean;
  reason: string | undefined;
  timer: [number, object] | undefined;
  questions: Array<[string, boolean]> | undefined;
};
// Reduce to legal events using the plan alone. Never send an eliminated
// seat's claims, a claim from an offline seat, or another setup command
// after completion. An eliminated seat's cancel is sent and changes nothing.
function plan({ out, steps: history }: History) {
  const online = new Set([0, 1, 2, 3, 4].filter((seat) => seat !== out));
  const claims = new Map<string, CabinRole>();
  const steps: PlanStep[] = [];
  let started: PlanStep | undefined;
  for (const [seat, action] of history) {
    const playerId = id(seat);
    // Once the search has started, only a cancel is sent: it changes nothing.
    if (started) {
      if (action !== "cancel") continue;
      steps.push({ ...started, playerId, action, duplicate: false });
      break;
    }
    if (seat === out) {
      if (action === "cancel")
        steps.push({
          playerId,
          action,
          claims: Object.fromEntries(claims),
          phase: ["SETUP", "setup"],
          duplicate: false,
          reason: undefined,
          timer: undefined,
          questions: undefined,
        });
      continue;
    }
    if (action === "cancel") {
      steps.push({
        playerId,
        action,
        claims: Object.fromEntries(claims),
        phase: ["CANCELLED", "idle"],
        duplicate: false,
        reason: `actions.cancelledByPlayer|name:${playerId}`,
        timer: undefined,
        questions: undefined,
      });
      break;
    }
    if (action === "back") online.add(seat);
    else if (action === "away") online.delete(seat);
    else if (online.has(seat)) claims.set(playerId, action);
    else continue;
    const held = [...claims.values()].filter((r) => r !== "CREW");
    const duplicate = new Set(held).size !== held.length;
    const waiting = [0, 1, 2, 3, 4].some(
      (i) => i !== out && !claims.has(id(i)),
    );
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
      reason: phase === "CANCELLED" ? invalid : undefined,
      timer: phase === "ACTIVE" ? [30000, {}] : undefined,
      questions:
        phase === "ACTIVE"
          ? [0, 1, 2, 3, 4].filter((i) => i !== out).map((i) => [id(i), true])
          : undefined,
    });
    if (phase === "ACTIVE") started = steps.at(-1);
    else if (phase !== "SETUP") break;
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
    "For every setup, the search starts as soon as every survivor, online or not, has a claim; a disconnect never starts it, and an offline player keeps their claim; once it has started, or from an eliminated player, a cancel changes nothing.",
    `${decision.replace("2026-12-12", "2026-12-18")}every ready check waits for offline players, so the setup waits for the last survivor to come back and claim. Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: an eliminated player is out of the game and cannot cancel. Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: any player can cancel during the ready check, and nobody once the action has begun.`,
    "SETUP",
  ],
  [
    "reason",
    "For every cancelled setup the reason is a translation key: an invalid distribution names errors.invalidRoleDistribution and a cancel names who cancelled.",
    "app/[lng]/game/page.tsx:364-373 and party/cult_cabin_search.test.ts:152-166",
    "Invalid role distribution",
  ],
  [
    "timer",
    "For every search that starts, the quiz runs 30 seconds with no answers yet.",
    "party/machine/gameMachine.ts cultCabinSearch.active timer and party/cult_cabin_search.test.ts:253-290",
    [0, {}],
  ],
  [
    "questions",
    "For every search that starts, each survivor gets one quiz question.",
    `${decision.replace("2026-12-12", "2026-12-18")}every survivor has claimed before the search starts, so every survivor gets a question.`,
    [],
  ],
  [
    "start",
    "For every search, setup begins empty and names who started it; a cancelled search leaves the search unused and can start again, while a search that has started cannot be started over.",
    "party/cult_cabin_search.test.ts:152-166 and 245-251",
    ["SETUP", "p0", {}, true],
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
      "party/machine/gameMachine.ts#gameMachine",
      "party/machine/cabin-claims.ts",
      "party/machine/gameMachine.ts#cabinSearchActive",
      "party/machine/gameMachine.ts#cabinSearchCancelled",
      "party/machine/gameMachine.ts#startCultCabinSearch",
      "party/machine/gameMachine.ts#claimCabinSearchRole",
      "party/machine/gameMachine.ts#resolveCabinSetup",
      "party/machine/gameMachine.ts#cancelCabinSearch",
      "party/machine/gameMachine.ts#isInGame",
    ],
    law: {
      statement,
      authority,
      limits:
        "Five players, at most one eliminated before the search, during setup until it starts or is cancelled, and one cancel after it starts. An eliminated seat sends only cancels. Excludes which question each player gets, quiz answers, the search's completion and the timer's expiry.",
    },
    histories: histories(arbitrary, cases),
    reached: (history) => {
      const reached = new Set<string>();
      const steps = plan(history);
      if (history.out !== null) {
        reached.add("eliminated");
        if (steps.some((step) => step.phase[0] === "ACTIVE"))
          reached.add("survivors");
      }
      const away = new Set<string>();
      let returned = false;
      for (const [index, step] of steps.entries()) {
        const { playerId, action, claims, duplicate, phase } = step;
        const prior = steps[index - 1]?.claims[playerId];
        if (action === "cancel")
          reached.add(
            phase[0] === "ACTIVE"
              ? "lateCancel"
              : playerId === id(history.out ?? -1)
                ? "eliminatedCancel"
                : "cancel",
          );
        else if (action === "away") {
          away.add(playerId);
          if (prior) reached.add("reserved");
          const others = steps[index].claims;
          if (
            phase[0] === "SETUP" &&
            !others[playerId] &&
            [0, 1, 2, 3, 4].every(
              (i) => i === history.out || id(i) === playerId || others[id(i)],
            )
          )
            reached.add("last");
        } else if (action === "back") {
          if (away.delete(playerId)) {
            reached.add("returned");
            returned = true;
          }
        } else {
          if (prior) reached.add(prior === action ? "repeat" : "changed");
          if (duplicate) {
            reached.add(
              action === "NAVIGATOR" ? "conflict" : action.toLowerCase(),
            );
            if (
              Object.keys(claims).length ===
              5 - (history.out === null ? 0 : 1)
            )
              reached.add("closing");
          }
          if (phase[0] === "ACTIVE" && returned) reached.add("early");
          if (Object.values(claims).filter((r) => r === "CREW").length >= 2)
            reached.add("crew");
        }
        if (!duplicate && phase[0] === "CANCELLED") reached.add("missing");
      }
      return reached;
    },
    model: (h) => {
      if (field === "errors") return [];
      const steps = plan(h);
      // The first living seat starts the search, and the next one starts it
      // again after each cancel: a new setup after a cancel that ended the
      // search; otherwise the search as it was.
      const [first, second] = living(h);
      if (field === "start")
        return [
          ["SETUP", id(first), {}, false],
          ...steps
            .filter((step) => step.action === "cancel")
            .map((step) =>
              step.phase[0] === "CANCELLED"
                ? ["SETUP", id(second), {}, false]
                : [step.phase[0], id(first), step.claims, false],
            ),
        ];
      return steps.map((step) => step[field]);
    },
    driver(h, observe) {
      voyage(5, false, observe, (actor) => {
        if (h.out !== null)
          actor.send({ type: "DENIAL_OF_COMMAND", playerId: id(h.out) });
        const start = (seat: number) => {
          actor.send({
            type: "START_CULT_CABIN_SEARCH",
            initiatorId: id(seat),
          });
          const { cabinSearchStatus: status, isCultCabinSearchUsed } =
            actor.getSnapshot().context;
          observe("start", [
            status?.state,
            status?.initiatorId,
            status?.claims,
            isCultCabinSearchUsed,
          ]);
        };
        const [first, second] = living(h);
        start(first);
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
          if (action === "cancel")
            actor.send({ type: "CANCEL_CULT_CABIN_SEARCH", playerId });
          else if (action === "away")
            actor.send({ type: "PLAYER_DISCONNECTED", playerId });
          // A returning player joins again.
          else if (action === "back") actor.send(join(playerId));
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
              status.cancellationReason === invalid &&
              action !== "cancel" &&
              new Set(Object.values(status.claims).filter((r) => r !== "CREW"))
                .size !==
                Object.values(status.claims).filter((r) => r !== "CREW").length,
          );
          observe("reason", status?.cancellationReason);
          observe(
            "timer",
            status?.state === "ACTIVE"
              ? [
                  (status.endTime ?? 0) - (status.startTime ?? 0),
                  status.playerAnswers,
                ]
              : undefined,
          );
          observe(
            "questions",
            status?.state === "ACTIVE"
              ? Object.entries(status.playerQuestions ?? {})
                  .sort()
                  .map(([player, index]) => [
                    player,
                    Number.isInteger(index) && index >= 0 && index < 10,
                  ])
              : undefined,
          );
          if (action === "cancel") start(second);
        }
      });
    },
    check: (_, trace, expected) => check(law, trace, checkpoint, expected),
    calibrations:
      field === "errors"
        ? actorFailure(law, "crew")
        : calibration(
            law,
            field === "reason" ? "missing" : "crew",
            checkpoint,
            wrong,
          ),
  });
}
