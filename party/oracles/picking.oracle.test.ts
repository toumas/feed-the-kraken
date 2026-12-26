/**
 * This oracle owns manual role picking from the start to the deal or the
 * cancel: who may pick, confirm and cancel, what each pick and cancel does,
 * and that every start begins clean. It is checked on the game state after
 * every message, and owns the picking steps in party/machine/gameMachine.ts.
 *
 * ```ts
 * actor.send({ type: "SELECT_ROLE", playerId: "p1", role: "PIRATE" }) // → p1's pick is Pirate, not confirmed
 * actor.send({ type: "CONFIRM_ROLE", playerId: "p1" }) // → confirmed; the last confirm deals the picks when they match the counts
 * actor.send({ type: "SELECT_ROLE", playerId: "p1", role: "SAILOR" }) // → nothing, once p1 has confirmed
 * actor.send({ type: "SELECT_ROLE", playerId: "p5", role: "CULT_LEADER" }) // → nothing, when p5 was kicked or left
 * actor.send({ type: "CANCEL_ROLE_SELECTION", playerId: "p3" }) // → everyone in the lobby, told "Cancelled by p3"
 * actor.send({ type: "START_GAME", playerId: "p0" }) // → a fresh start: no cancel note, no old picks
 * ```
 *
 * Why can a player who is gone still pick? A phone keeps its seat until its
 * socket closes, so a kicked phone that stays open, or one that sent Leave
 * and kept its socket, still sends messages in that player's name. If its
 * pick counts, the deal holds a role for someone not at the table: six roles
 * for five players, and a Pirate's phone names a second Pirate who is gone.
 *
 * A player who has confirmed can still send a pick too: their phone shows the
 * roles until the server has answered, so a quick tap comes after the confirm.
 *
 * Three parts decide each state. The roster: the players in the game, joined
 * in the lobby, with p5 and p6 possibly kicked or gone before the start. The
 * picks: each player's last role and whether they confirmed it. The phase:
 * the lobby, picking, or the voyage the picks or an automatic start dealt.
 *
 * For every pick, confirm or cancel during picking from someone not in the
 * roster, nothing changes. For every pick by a player in the roster who has
 * not confirmed, their pick is that role, unconfirmed; once every player has confirmed, picks that
 * match the counts are the deal, one role for each player in the roster, and
 * any others are all cleared for everyone to pick again. For every cancel by a
 * player in the roster, everyone is back in the lobby with the same players
 * and counts, told who cancelled. For every confirmed pick, it stays as it is
 * until everyone has to choose again or the picking ends: "Once confirmed,
 * your role cannot be changed." For every start, the game begins clean: a
 * manual start with no picks and no cancel note, an automatic one with no
 * picking at all. For every sequence of these messages, no event throws.
 * Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: a player who left
 * or was kicked must not get a role; anyone in the game may cancel; a new game
 * starts clean. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: a
 * confirmed role can no longer be changed.
 *
 * The model replays the plan from the roster and the counts the host set,
 * with the deal rule from the counts alone, and predicts the state after each
 * message: the phase, the roster, the counts, the picking status (in the
 * lobby and the voyage only its state and cancel note) and the deal (exact
 * after picking, as players and roles after an automatic start). The driver
 * runs the real machine with Math.random held still, and records each state
 * under the message's kind, so each law reads its own messages.
 *
 * Limits: a player in the roster confirms only once they have picked;
 * confirming with no pick is the message-shapes oracle's. Moves outside picking, other
 * than the host's starts in the lobby, are not sent. What each phone is shown
 * of the picks is the visibility oracle's.
 */
import {
  differs,
  type Observation,
  oracleProperty,
  pass,
} from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { createActor } from "xstate";
import type { Role, RoleCounts } from "../../app/types";
import { gameMachine } from "../machine/gameMachine";
import { actorFailure, calibration, histories, id } from "./voyage";

const decision =
  "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: a player who left or was kicked must not get a role; anyone in the game may cancel; a new game starts clean.";
const HOST = id(0);
// Names differ from ids, so the cancel note must name the player.
const nameOf = (playerId: string) => `Captain ${playerId}`;
const join = (playerId: string) => ({
  type: "JOIN_LOBBY" as const,
  playerId,
  playerName: nameOf(playerId),
  playerPhoto: null,
});
const BASE = 5;
const ROLES: Role[] = ["SAILOR", "PIRATE", "CULT_LEADER", "CULTIST"];

// --- Histories --------------------------------------------------------------

// p5 and p6 join the lobby; each may stay, be kicked by the host, or leave.
const fate = fc.constantFrom("stays", "kicked", "left");
type Fate = "stays" | "kicked" | "left";
const act = fc.oneof(
  { arbitrary: fc.constant("pick"), weight: 4 },
  { arbitrary: fc.constant("confirm"), weight: 4 },
  { arbitrary: fc.constant("cancel"), weight: 1 },
  { arbitrary: fc.constantFrom("manual", "automatic"), weight: 1 },
);
// "fit" picks the role the counts give this seat, so whole rounds match often.
const role = fc.oneof(
  { arbitrary: fc.constant("fit"), weight: 3 },
  { arbitrary: fc.constantFrom(...ROLES), weight: 1 },
);
const arbitrary = fc.record({
  extras: fc.tuple(fate, fate),
  steps: fc.array(
    fc.record({ who: fc.integer({ min: 0, max: 6 }), act, role }),
    // Of the full length: by default most histories end before anyone confirms.
    { maxLength: 40, size: "max" },
  ),
});
type History = {
  extras: readonly [Fate, Fate];
  steps: readonly { who: number; act: string; role: string }[];
};

type Act = "pick" | "confirm" | "cancel" | "manual" | "automatic";
type Move = { who: string; act: Act; role: Role; kind: string };
type Plan = {
  extras: readonly [Fate, Fate];
  roster: string[];
  counts: RoleCounts;
  moves: Move[];
};

// The host sets the counts after the lobby settles: one Cult Leader, one
// Pirate, and a Sailor for every other seat.
const countsFor = (seats: number): RoleCounts => ({
  SAILOR: seats - 2,
  PIRATE: 1,
  CULT_LEADER: 1,
  CULTIST: 0,
});
const rolesOf = (counts: RoleCounts) =>
  ROLES.flatMap((r) => Array<Role>(counts[r]).fill(r));
const sorted = (roles: Role[]) => [...roles].sort();
// Key order carries no meaning: both sides list players by id.
const ordered = <T>(o: Record<string, T>) =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

// --- Model ------------------------------------------------------------------

type Picks = Record<string, { role: Role; confirmed: boolean }>;
type State = {
  phase: "lobby" | "picking" | "voyage";
  picks: Picks;
  reason: string | null;
  manual: boolean;
  deal: Record<string, Role> | null;
};

const fresh = (manual: boolean): State => ({
  phase: manual ? "picking" : "voyage",
  picks: {},
  reason: null,
  manual,
  deal: null,
});

// Whether a move reaches the game: only the host starts, in the lobby, and a
// player in the roster has something to confirm. Anyone may send the rest
// while picking.
function legal(plan: Plan, state: State, move: Pick<Move, "who" | "act">) {
  const inRoster = plan.roster.includes(move.who);
  if (move.act === "manual" || move.act === "automatic")
    return state.phase === "lobby" && move.who === HOST;
  if (state.phase !== "picking") return false;
  return !inRoster || move.act !== "confirm" || move.who in state.picks;
}

// One message's effect, by the laws: outsiders change nothing; a pick is the
// player's new unconfirmed role, unless they have confirmed; the last confirm deals matching picks or
// clears them all; a cancel returns to the lobby with who cancelled; a start
// begins clean.
function step(plan: Plan, state: State, move: Move): State {
  if (!plan.roster.includes(move.who)) return state;
  switch (move.act) {
    case "manual":
    case "automatic":
      return fresh(move.act === "manual");
    case "cancel":
      return {
        ...state,
        phase: "lobby",
        reason: `actions.cancelledByPlayer|name:${nameOf(move.who)}`,
      };
    case "pick":
      if (state.picks[move.who]?.confirmed) return state;
      return {
        ...state,
        picks: {
          ...state.picks,
          [move.who]: { role: move.role, confirmed: false },
        },
      };
    case "confirm": {
      const picks = {
        ...state.picks,
        [move.who]: { ...state.picks[move.who], confirmed: true },
      };
      if (!plan.roster.every((p) => picks[p]?.confirmed))
        return { ...state, picks };
      const chosen = plan.roster.map((p) => picks[p].role);
      const fits =
        sorted(chosen).join() === sorted(rolesOf(plan.counts)).join();
      return fits
        ? {
            ...state,
            picks,
            phase: "voyage",
            deal: Object.fromEntries(plan.roster.map((p, i) => [p, chosen[i]])),
          }
        : { ...state, picks: {} };
    }
  }
}

// The kind each message is recorded under: one law reads each kind.
const kindOf = (
  plan: Plan,
  state: State,
  { who, act }: Pick<Move, "who" | "act">,
) => {
  if (!plan.roster.includes(who)) return "outsider";
  if (act === "manual" || act === "automatic") return "start";
  if (act !== "cancel" && state.picks[who]?.confirmed) return "again";
  return act;
};

const VALUE = {
  lobby: { lobby: "waiting" },
  picking: { playing: "roleSelection" },
  voyage: { playing: "idle" },
};

function record(plan: Plan, state: State, unmatched: boolean) {
  const status =
    state.phase === "picking"
      ? {
          state: "SELECTING",
          selections: ordered(state.picks),
          unmatched,
          reason: state.reason,
        }
      : state.phase === "lobby"
        ? { state: "CANCELLED", reason: state.reason }
        : state.manual
          ? { state: "COMPLETED", reason: null }
          : null;
  return {
    value: VALUE[state.phase],
    players: plan.roster,
    counts: plan.counts,
    status,
    deal:
      state.phase !== "voyage"
        ? null
        : state.manual
          ? state.deal && ordered(state.deal)
          : {
              players: [...plan.roster].sort(),
              roles: sorted(rolesOf(plan.counts)),
            },
  };
}

function model(plan: Plan) {
  let state = fresh(true);
  // Once a round clears, picking shows it until the next start.
  let unmatched = false;
  const records: [string, unknown][] = [["start", record(plan, state, false)]];
  for (const move of plan.moves) {
    const next = step(plan, state, move);
    if (move.act === "manual" || move.act === "automatic") unmatched = false;
    else if (
      move.act === "confirm" &&
      next !== state &&
      next.phase === "picking" &&
      Object.keys(next.picks).length === 0
    )
      unmatched = true;
    state = next;
    records.push([move.kind, record(plan, state, unmatched)]);
  }
  return records;
}

// The plan keeps the moves that reach the game, and gives "fit" picks the
// role the counts give that seat.
function resolve({ extras, steps }: History): Plan {
  const roster = [
    ...Array.from({ length: BASE }, (_, i) => id(i)),
    ...extras.flatMap((f, i) => (f === "stays" ? [id(BASE + i)] : [])),
  ];
  const counts = countsFor(roster.length);
  const plan: Plan = { extras, roster, counts, moves: [] };
  let state = fresh(true);
  for (const s of steps) {
    const who = id(s.who);
    const seat = roster.indexOf(who);
    const act = s.act as Act;
    const move: Move = {
      who,
      act,
      kind: kindOf(plan, state, { who, act }),
      role:
        s.role === "fit"
          ? rolesOf(counts)[Math.max(seat, 0) % roster.length]
          : (s.role as Role),
    };
    if (!legal(plan, state, move)) continue;
    plan.moves.push(move);
    state = step(plan, state, move);
  }
  return plan;
}

// --- Driver -----------------------------------------------------------------

function driver(plan: Plan, observe: (c: string, v: unknown) => void) {
  const actor = createActor(gameMachine);
  const random = vi.spyOn(Math, "random").mockReturnValue(0.25);
  actor.subscribe({ error: (error) => observe("error", String(error)) });
  const start = (manual: boolean) => {
    actor.send({
      type: "SET_ROLE_DISTRIBUTION_MODE",
      playerId: HOST,
      mode: manual ? "manual" : "automatic",
    });
    actor.send({ type: "START_GAME", playerId: HOST });
  };
  const snap = () => {
    const s = actor.getSnapshot();
    const status = s.context.roleSelectionStatus;
    const picking = s.matches({ playing: "roleSelection" });
    const assignments = s.context.assignments;
    return {
      value: s.value,
      players: s.context.players.map((p) => p.id),
      counts: s.context.roleCounts,
      status: status
        ? picking
          ? {
              state: status.state,
              selections: ordered(status.selections),
              unmatched: status.unmatched === true,
              reason: status.cancellationReason ?? null,
            }
          : { state: status.state, reason: status.cancellationReason ?? null }
        : null,
      deal: !assignments
        ? null
        : status?.state === "COMPLETED"
          ? ordered(assignments)
          : {
              players: Object.keys(assignments).sort(),
              roles: sorted(Object.values(assignments)),
            },
    };
  };
  try {
    actor.start();
    actor.send({ ...join(HOST), type: "CREATE_LOBBY", code: "TEST" });
    for (let i = 1; i < BASE + 2; i++) actor.send(join(id(i)));
    plan.extras.forEach((f, i) => {
      const who = id(BASE + i);
      if (f === "kicked")
        actor.send({
          type: "KICK_PLAYER",
          playerId: HOST,
          targetPlayerId: who,
        });
      if (f === "left") actor.send({ type: "LEAVE_LOBBY", playerId: who });
    });
    actor.send({
      type: "SET_ROLE_COUNTS",
      playerId: HOST,
      counts: plan.counts,
    });
    start(true);
    observe("start", snap());
    for (const move of plan.moves) {
      if (move.act === "manual" || move.act === "automatic")
        start(move.act === "manual");
      else if (move.act === "pick")
        actor.send({
          type: "SELECT_ROLE",
          playerId: move.who,
          role: move.role,
        });
      else if (move.act === "confirm")
        actor.send({ type: "CONFIRM_ROLE", playerId: move.who });
      else actor.send({ type: "CANCEL_ROLE_SELECTION", playerId: move.who });
      observe(move.kind, snap());
    }
  } catch (error) {
    observe("error", String(error));
  } finally {
    actor.stop();
    random.mockRestore();
  }
}

// --- Histories by hand ------------------------------------------------------

const fit = (who: number[]) =>
  who.flatMap((w) => [
    { who: w, act: "pick", role: "fit" },
    { who: w, act: "confirm", role: "fit" },
  ]);
const everyone = [0, 1, 2, 3, 4];
const cases: Record<string, History> = {
  "outsider kicked": {
    extras: ["kicked", "stays"],
    steps: [
      { who: 5, act: "pick", role: "CULT_LEADER" },
      { who: 5, act: "confirm", role: "fit" },
      ...fit([...everyone, 6]),
    ],
  },
  "outsider left": {
    extras: ["stays", "left"],
    steps: [
      { who: 1, act: "pick", role: "fit" },
      { who: 6, act: "cancel", role: "fit" },
      { who: 6, act: "pick", role: "PIRATE" },
    ],
  },
  dealt: { extras: ["kicked", "left"], steps: fit(everyone) },
  unmatched: {
    extras: ["kicked", "left"],
    steps: everyone.flatMap((w) => [
      { who: w, act: "pick", role: "CULT_LEADER" },
      { who: w, act: "confirm", role: "fit" },
    ]),
  },
  "picked again": {
    extras: ["kicked", "left"],
    steps: [
      { who: 1, act: "pick", role: "PIRATE" },
      { who: 1, act: "confirm", role: "fit" },
      { who: 1, act: "pick", role: "PIRATE" },
      { who: 1, act: "confirm", role: "fit" },
      { who: 1, act: "pick", role: "SAILOR" },
    ],
  },
  cancel: {
    extras: ["stays", "kicked"],
    steps: [
      { who: 2, act: "pick", role: "PIRATE" },
      { who: 3, act: "cancel", role: "fit" },
    ],
  },
  "restart automatic": {
    extras: ["kicked", "left"],
    steps: [
      { who: 1, act: "pick", role: "SAILOR" },
      { who: 3, act: "cancel", role: "fit" },
      { who: 0, act: "automatic", role: "fit" },
    ],
  },
  "restart manual": {
    extras: ["left", "left"],
    steps: [
      ...everyone.flatMap((w) => [
        { who: w, act: "pick", role: "PIRATE" },
        { who: w, act: "confirm", role: "fit" },
      ]),
      { who: 1, act: "pick", role: "SAILOR" },
      { who: 4, act: "cancel", role: "fit" },
      { who: 0, act: "manual", role: "fit" },
      ...fit(everyone),
    ],
  },
};

function reached(plan: Plan, _: unknown, expected: [string, unknown][]) {
  const out = new Set<string>();
  const kicked = plan.extras.flatMap((f, i) =>
    f === "kicked" ? [id(BASE + i)] : [],
  );
  let cancelled = false;
  for (const [i, move] of plan.moves.entries()) {
    if (!plan.roster.includes(move.who))
      out.add(kicked.includes(move.who) ? "outsider kicked" : "outsider left");
    else if (move.act === "cancel") {
      out.add("cancel");
      cancelled = true;
    } else if (move.act === "manual" || move.act === "automatic") {
      if (cancelled) out.add(`restart ${move.act}`);
    }
    const [, rec] = expected[i + 1] as [
      string,
      { status: unknown; deal: unknown },
    ];
    const status = rec.status as {
      unmatched?: boolean;
      state: string;
      selections?: Picks;
    } | null;
    if (
      move.kind === "again" &&
      move.act === "pick" &&
      status?.selections?.[move.who].role !== move.role
    )
      out.add("picked again");
    if (status?.unmatched) out.add("unmatched");
    if (status?.state === "COMPLETED") out.add("dealt");
  }
  return [...out];
}

// --- Laws -------------------------------------------------------------------

const LIMITS =
  "Players in the game confirm only once they have picked; confirming with no pick is the message-shapes oracle's. Moves outside picking, other than the host's starts in the lobby, are not sent. Lobbies of 5 to 7 with counts of one Cult Leader, one Pirate and Sailors.";

const laws = [
  [
    "picking-outsiders",
    ["outsider"],
    "For every pick, confirm or cancel during picking from someone not in the game, nothing changes.",
    decision,
    "outsider kicked",
  ],
  [
    "picking-picks",
    ["pick", "confirm"],
    "For every pick by a player in the game who has not confirmed, their pick is that role, unconfirmed; once every player has confirmed, picks that match the counts are the deal, one role per player in the game, and any others are all cleared to pick again.",
    `${decision} Re-picking an unmatched round: the selection oracle's law (Decision by the same, 2026-12-17).`,
    "dealt",
  ],
  [
    "picking-final",
    ["again"],
    "For every confirmed pick, it stays as it is until everyone has to choose again or the picking ends.",
    'app/i18n/locales/en/common.json, roleSelection.instruction: "Once confirmed, your role cannot be changed." Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: a confirmed role can no longer be changed.',
    "picked again",
  ],
  [
    "picking-cancel",
    ["cancel"],
    "For every cancel by a player in the game during picking, everyone is back in the lobby with the same players and counts, told who cancelled.",
    `${decision} The lobby shows actions.cancelledByPlayer with the name ("Cancelled by {{name}}", app/i18n/locales/en/common.json).`,
    "cancel",
  ],
  [
    "picking-clean-start",
    ["start"],
    "For every start, the game begins clean: a manual start with no picks and no cancel note, an automatic one with no picking at all.",
    decision,
    "restart automatic",
  ],
] as const;

for (const [law, kinds, statement, authority, at] of laws) {
  oracleProperty<History, [string, unknown][], Plan>({
    id: law,
    owns: [
      "party/machine/gameMachine.ts#openRoleSelection",
      "party/machine/gameMachine.ts#pickRole",
      "party/machine/gameMachine.ts#cancelPicks",
      "party/machine/gameMachine.ts#confirmPick",
      "party/machine/gameMachine.ts#picksDealt",
      "party/machine/gameMachine.ts#allRolesConfirmed",
      "party/machine/gameMachine.ts#canStartManual",
      "party/machine/gameMachine.ts#dealSelectedRoles",
      "party/machine/gameMachine.ts#dealRoles",
      "party/machine/gameMachine.ts#isInGame",
      "party/machine/gameMachine.ts#gameMachine",
    ],
    law: { statement, authority, limits: LIMITS },
    histories: histories(arbitrary, cases),
    resolve,
    model,
    reached,
    driver,
    check: (_, trace, expected) => {
      const mine = (k: string) => (kinds as readonly string[]).includes(k);
      return (
        differs(
          kinds.join("+"),
          law,
          trace
            .filter((x: Observation) => mine(x.checkpoint))
            .map((x) => [x.checkpoint, x.value]),
          expected.filter(([k]) => mine(k)),
        ) ?? pass
      );
    },
    calibrations: calibration(law, at, kinds[kinds.length - 1], {}),
  });
}

oracleProperty<History, [string, unknown][], Plan>({
  id: "picking-error",
  owns: [
    "party/machine/gameMachine.ts#openRoleSelection",
    "party/machine/gameMachine.ts#pickRole",
    "party/machine/gameMachine.ts#cancelPicks",
    "party/machine/gameMachine.ts#confirmPick",
    "party/machine/gameMachine.ts#picksDealt",
    "party/machine/gameMachine.ts#allRolesConfirmed",
    "party/machine/gameMachine.ts#canStartManual",
    "party/machine/gameMachine.ts#dealSelectedRoles",
    "party/machine/gameMachine.ts#dealRoles",
    "party/machine/gameMachine.ts#isInGame",
  ],
  law: {
    statement:
      "For every sequence of picks, confirms, cancels and starts, no event throws.",
    authority: "party/machine/gameMachine.test.ts, manual role selection",
    limits: LIMITS,
  },
  histories: histories(arbitrary, cases),
  resolve,
  model,
  reached,
  driver,
  check: (_, trace) =>
    differs(
      "error",
      "picking-error",
      trace.filter((x) => x.checkpoint === "error"),
      [],
    ) ?? pass,
  calibrations: actorFailure("picking-error", "cancel"),
});
