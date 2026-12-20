/**
 * This oracle owns how a voyage ends: the host's Back to Lobby, the finished
 * game after the Cult wins, and the room a table leaves behind. It is
 * checked on the game state after every message, and owns the end of the
 * voyage's steps and guards in party/machine/gameMachine.ts.
 *
 * ```ts
 * actor.send({ type: "BACK_TO_LOBBY", playerId: "p0" }) // → the lobby, every seat fresh, when p0 hosts between actions or after the game
 * actor.send({ type: "BACK_TO_LOBBY", playerId: "p3" }) // → nothing: p3 is not the host
 * actor.send({ type: "DENIAL_OF_COMMAND", playerId: "p2" }) // → nothing once the Cult has won
 * actor.send({ type: "LEAVE_LOBBY", playerId: "p5" }) // → the room is empty when p5 was the last player
 * actor.send({ type: "CREATE_LOBBY", playerId: "q0", code: "TEST" }) // → a fresh lobby with q0 its host
 * ```
 *
 * Why must the room empty when the last player leaves mid-voyage? A voyage
 * admits only the players it started with, so a room whose players have all
 * left would refuse everyone who comes to its code, for good: the server
 * answers a stranger "voyage already started", and creating a lobby there
 * is ignored.
 *
 * Three parts decide each state. The host: the first player still at the
 * table, who alone ends the voyage. The finish: the Cult Leader fed to the
 * Kraken, after which the voyage waits only for the host. The table: the
 * players still in the room; when nobody is left, the room is empty.
 *
 * For every Back to Lobby, it works only from the host, between actions or
 * after the game is over, never while a ritual waits for answers; everyone
 * at the table returns to the lobby with a fresh seat and no role, the host
 * stays the host, and nothing of the voyage is kept; anyone else's Back to
 * Lobby changes nothing. For every message after the Cult has won, only the
 * host's Back to Lobby or Reset and a player leaving change anything
 * ("the Cult Leader and all Cultists immediately win the game"). For every
 * room, when the last player leaves between actions, after the game or in
 * the lobby, the room is empty, and the next player to create a lobby there
 * gets a fresh one and hosts it. For every sequence of these messages, no
 * event throws. Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20:
 * these rules, and an emptied room opens again.
 *
 * The model keeps the phase, who is at the table in seat order, who is out,
 * the feeds used and the Cult Leader's seat, and predicts the phase, the
 * table (each player, whether they host, whether they are out), whether
 * any of the voyage's deal is kept (the roles, the Captain, the deal Reset
 * restores, the picks), the feeds used and whether the Cult won. The driver deals
 * six seats by hand with the Cult Leader on the history's seat, then sends
 * each step from its sender's seat; a feed is the request and the target's
 * yes.
 *
 * Limits: no one leaves, and Denial of Command is not sent, while a ritual
 * waits (a leave there is ignored and remains an open question); a voyage
 * is not started again from the lobby. Who may Reset and what it restores
 * are the deal and identity oracles'; the role counts a leave changes are
 * the deal oracle's.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { Role } from "../machine/types";
import { actorFailure, histories, id, voyage } from "./voyage";

const decision =
  "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: these rules, and an emptied room opens again.";
const SEATS = 6;
const STRANGER = "q0";
const deck: Role[] = [
  "CULT_LEADER",
  "PIRATE",
  "PIRATE",
  "SAILOR",
  "SAILOR",
  "SAILOR",
];

// --- Histories --------------------------------------------------------------

const KINDS = [
  "feed",
  "deny",
  "ritual",
  "no",
  "lobby",
  "reset",
  "leave",
  "create",
] as const;
type Kind = (typeof KINDS)[number];
type Step = { kind: Kind; by: number; target: number };
type History = { leader: number; steps: Step[] };
const seat0 = fc.integer({ min: 0, max: SEATS - 1 });
const arbitrary: fc.Arbitrary<History> = fc.record({
  leader: seat0,
  steps: fc.array(
    fc.record({
      kind: fc.oneof(
        { arbitrary: fc.constant<Kind>("feed"), weight: 3 },
        { arbitrary: fc.constantFrom<Kind>("deny", "ritual", "no"), weight: 2 },
        { arbitrary: fc.constant<Kind>("lobby"), weight: 2 },
        { arbitrary: fc.constant<Kind>("reset"), weight: 1 },
        { arbitrary: fc.constant<Kind>("leave"), weight: 3 },
        { arbitrary: fc.constant<Kind>("create"), weight: 1 },
      ),
      by: seat0,
      target: seat0,
    }),
    { maxLength: 30 },
  ),
});
// Each move carries the law that reads its result, named from the plan.
type Move = { kind: Kind; by: string; target: string; at: string };
type Plan = { leader: number; moves: Move[] };

// --- Model ------------------------------------------------------------------

type Phase = "idle" | "pending" | "over" | "lobby" | "empty";
type State = {
  phase: Phase;
  table: string[];
  out: string[];
  feeds: number;
  leader: string;
  starter: string;
};

const begin = (leader: number): State => ({
  phase: "idle",
  table: Array.from({ length: SEATS }, (_, i) => id(i)),
  out: [],
  feeds: 0,
  leader: id(leader),
  starter: "",
});
const dealt = (s: State) =>
  s.phase === "idle" || s.phase === "pending" || s.phase === "over";
const inGame = (s: State, p: string) =>
  s.table.includes(p) && !s.out.includes(p);
const host = (s: State) => s.table[0];

// Whether a move is sent. Feeds, Denial of Command and rituals are sent
// between actions only by players in the game (the removal, eliminated and
// ritual oracles own the rest), and after the Cult won by anyone at the
// table; nobody leaves or denies while a ritual waits; a stranger creates a
// lobby only once the room is empty.
function legal(s: State, { kind, by, target }: Omit<Move, "at">) {
  if (kind === "create") return s.phase === "empty" || s.phase === "over";
  if (!s.table.includes(by)) return false;
  if (s.phase === "over") return true;
  switch (kind) {
    case "feed":
      return (
        s.phase === "idle" &&
        inGame(s, by) &&
        inGame(s, target) &&
        by !== target &&
        s.feeds < 2
      );
    case "deny":
    case "ritual":
      return s.phase === "idle" && inGame(s, by);
    case "no":
      return s.phase === "pending" && by === s.starter;
    case "leave":
      return s.phase !== "pending";
    default:
      return true;
  }
}

// The voyage's start: every seat at the table back in the game, no feeds.
const fresh = (s: State, phase: Phase): State => ({
  ...s,
  phase,
  out: [],
  feeds: 0,
});

// One message's effect, by the laws.
function step(s: State, m: Omit<Move, "at">): State {
  const { kind, by, target } = m;
  if (kind === "leave") {
    const table = s.table.filter((p) => p !== by);
    // Nobody left: the room is empty, whatever phase it was in.
    return table.length === 0
      ? { ...fresh(s, "empty"), table }
      : { ...s, table, out: s.out.filter((p) => p !== by) };
  }
  if (kind === "create")
    return s.phase === "empty"
      ? { ...fresh(s, "lobby"), table: [STRANGER] }
      : s;
  // Only the host ends a voyage, and never while a ritual waits.
  if (kind === "lobby")
    return by === host(s) && (s.phase === "idle" || s.phase === "over")
      ? fresh(s, "lobby")
      : s;
  if (kind === "reset")
    return by === host(s) && dealt(s) ? fresh(s, "idle") : s;
  // After the Cult won, nothing else changes anything.
  if (s.phase === "over") return s;
  switch (kind) {
    case "feed":
      return {
        ...s,
        out: [...s.out, target],
        feeds: s.feeds + 1,
        phase: target === s.leader ? "over" : s.phase,
      };
    case "deny":
      return { ...s, out: [...s.out, by] };
    case "ritual":
      return { ...s, phase: "pending", starter: by };
    default:
      return { ...s, phase: "idle" };
  }
}

function record(s: State) {
  return {
    phase: s.phase,
    table: s.table.map((p) => [p, p === host(s), s.out.includes(p)]),
    // The roles, the Captain, the deal Reset restores and the picks.
    voyage: Array(4).fill(dealt(s)),
    feeds: s.feeds,
    won: s.phase === "over",
  };
}

// The law that reads each message's result: Back to Lobby's own, the
// finished game's for anything else sent after the Cult won, and the empty
// room's for leaving and creating.
function checkpointOf(before: State, kind: Kind) {
  if (kind === "lobby") return "lobby";
  if (before.phase === "over" && kind !== "leave") return "over";
  return kind === "leave" || kind === "create" ? "empty" : "step";
}

function resolve(h: History): Plan {
  const moves: Move[] = [];
  let s = begin(h.leader);
  for (const x of h.steps) {
    const by = x.kind === "create" ? STRANGER : id(x.by);
    const move = { kind: x.kind, by, target: id(x.target) };
    if (!legal(s, move)) continue;
    moves.push({ ...move, at: checkpointOf(s, move.kind) });
    s = step(s, move);
  }
  return { leader: h.leader, moves };
}

function model({ leader, moves }: Plan) {
  let s = begin(leader);
  return moves.map((m): [string, unknown] => {
    s = step(s, m);
    return [m.at, record(s)];
  });
}

// --- Driver -----------------------------------------------------------------

const PHASES: [Phase, object][] = [
  ["idle", { playing: "idle" }],
  ["pending", { playing: { conversion: "pending" } }],
  ["over", { playing: "over" }],
  ["lobby", { lobby: "waiting" }],
  ["empty", { lobby: "empty" }],
];

function driver(
  { leader, moves }: Plan,
  observe: (c: string, v: unknown) => void,
) {
  voyage(SEATS, true, observe, (actor) => {
    const roles = [...deck];
    [roles[0], roles[leader]] = [roles[leader], roles[0]];
    roles.forEach((role, i) => {
      actor.send({ type: "SELECT_ROLE", playerId: id(i), role });
      actor.send({ type: "CONFIRM_ROLE", playerId: id(i) });
    });
    const snap = () => {
      const s = actor.getSnapshot();
      const c = s.context;
      return {
        phase:
          PHASES.find(([, v]) => s.matches(v as never))?.[0] ??
          JSON.stringify(s.value),
        table: c.players.map((p) => [p.id, p.isHost, p.isEliminated]),
        voyage: [
          c.assignments,
          c.captainId,
          c.originalRoles,
          c.roleSelectionStatus,
        ].map((x) => x !== undefined),
        feeds: c.feedTheKrakenCount,
        won: c.feedTheKrakenStatus?.result?.cultVictory === true,
      };
    };
    for (const { kind, by, target, at } of moves) {
      if (kind === "feed") {
        actor.send({
          type: "FEED_THE_KRAKEN_REQUEST",
          playerId: by,
          targetPlayerId: target,
        });
        actor.send({
          type: "FEED_THE_KRAKEN_RESPONSE",
          playerId: target,
          captainId: by,
          confirmed: true,
        });
      } else if (kind === "deny")
        actor.send({ type: "DENIAL_OF_COMMAND", playerId: by });
      else if (kind === "ritual")
        actor.send({ type: "START_CONVERSION", initiatorId: by });
      else if (kind === "no")
        actor.send({
          type: "RESPOND_CONVERSION",
          playerId: by,
          accept: false,
        });
      else if (kind === "lobby")
        actor.send({ type: "BACK_TO_LOBBY", playerId: by });
      else if (kind === "reset")
        actor.send({ type: "RESET_GAME", playerId: by });
      else if (kind === "leave")
        actor.send({ type: "LEAVE_LOBBY", playerId: by });
      else
        actor.send({
          type: "CREATE_LOBBY",
          code: "TEST",
          playerId: by,
          playerName: by,
          playerPhoto: null,
        });
      observe(at, snap());
    }
  });
}

// --- Histories by hand ------------------------------------------------------

const s = (kind: Kind, by = 0, target = 0): Step => ({ kind, by, target });
const everyoneLeaves = [0, 1, 2, 3, 4, 5].map((i) => s("leave", i));
const cases: Record<string, History> = {
  guest: { leader: 1, steps: [s("deny", 4), s("lobby", 3), s("lobby", 0)] },
  "during a ritual": {
    leader: 1,
    steps: [s("ritual", 2), s("lobby", 0), s("no", 2), s("lobby", 0)],
  },
  "new host": {
    leader: 1,
    steps: [s("feed", 2, 3), s("leave", 0), s("lobby", 1)],
  },
  over: {
    leader: 1,
    steps: [
      s("feed", 2, 1),
      s("deny", 3),
      s("feed", 4, 5),
      s("ritual", 2),
      s("lobby", 3),
      s("reset", 4),
      s("create"),
      s("leave", 2),
      s("reset", 0),
    ],
  },
  "over to lobby": {
    leader: 4,
    steps: [s("feed", 0, 4), s("lobby", 0)],
  },
  "emptied voyage": {
    leader: 1,
    steps: [s("deny", 3), ...everyoneLeaves, s("create")],
  },
  "emptied finish": {
    leader: 2,
    steps: [s("feed", 0, 2), ...everyoneLeaves, s("create")],
  },
  "emptied lobby": {
    leader: 1,
    steps: [s("lobby", 0), ...everyoneLeaves, s("create")],
  },
};

function reached({ leader, moves }: Plan) {
  const out = new Set<string>();
  const EMPTIED = { idle: "voyage", over: "finish", lobby: "lobby" } as const;
  let emptied = "";
  let state = begin(leader);
  for (const m of moves) {
    const before = state;
    state = step(state, m);
    if (m.kind === "lobby" && dealt(before) && m.by !== host(before))
      out.add("guest");
    if (m.kind === "lobby" && before.phase === "pending")
      out.add("during a ritual");
    if (state.phase === "lobby" && m.kind === "lobby" && m.by !== id(0))
      out.add("new host");
    if (m.at === "over" && state === before) out.add("over");
    if (before.phase === "over" && state.phase === "lobby")
      out.add("over to lobby");
    if (state.phase === "empty" && before.phase !== "empty")
      emptied = EMPTIED[before.phase as keyof typeof EMPTIED];
    if (m.kind === "create" && before.phase === "empty")
      out.add(`emptied ${emptied}`);
  }
  return [...out];
}

// --- Laws -------------------------------------------------------------------

const LIMITS =
  "Six seats dealt by hand. No one leaves or denies command while a ritual waits; a voyage is not started again from the lobby. Reset's own rules are the deal and identity oracles'; role counts are the deal oracle's.";

const laws = [
  [
    "endgame-lobby",
    "lobby",
    "For every Back to Lobby, it works only from the host, between actions or after the game is over, never while a ritual waits; everyone at the table returns to the lobby with a fresh seat and no role, the host stays the host, and nothing of the voyage is kept; anyone else's Back to Lobby changes nothing.",
    `${decision} The Back to Lobby button shows only to the host (app/components/views/GameView.tsx).`,
    "guest",
  ],
  [
    "endgame-over",
    "over",
    "For every message after the Cult has won, only the host's Back to Lobby or Reset and a player leaving change anything.",
    `${decision} "The Cult Leader and all Cultists immediately win the game" (rulebook, Feed the Kraken).`,
    "over",
  ],
  [
    "endgame-empty",
    "empty",
    "For every room, when the last player leaves between actions, after the game or in the lobby, the room is empty, and the next player to create a lobby there gets a fresh one and hosts it.",
    `${decision}`,
    "emptied voyage",
  ],
] as const;

for (const [law, at, statement, authority, history] of laws) {
  oracleProperty<History, [string, unknown][], Plan>({
    id: law,
    owns: [
      "party/machine/gameMachine.ts#endVoyage",
      "party/machine/gameMachine.ts#cultWon",
      "party/machine/gameMachine.ts#unseat",
    ],
    law: { statement, authority, limits: LIMITS },
    histories: histories(arbitrary, cases),
    resolve,
    model,
    reached,
    driver,
    check: (_, trace, expected) =>
      differs(
        "error",
        law,
        trace.filter((x) => x.checkpoint === "error"),
        [],
      ) ??
      differs(
        at,
        law,
        trace.filter((x) => x.checkpoint === at).map((x) => x.value),
        expected.filter(([k]) => k === at).map(([, v]) => v),
      ) ??
      pass,
    calibrations: [
      {
        name: `wrong ${at}`,
        law,
        history: { constructed: history },
        corrupt: (trace) =>
          trace.map((x) =>
            x.checkpoint === at
              ? { ...x, value: { ...(x.value as object), phase: "idle" } }
              : x,
          ),
      },
    ],
  });
}

oracleProperty<History, [string, unknown][], Plan>({
  id: "endgame-error",
  owns: [
    "party/machine/gameMachine.ts#endVoyage",
    "party/machine/gameMachine.ts#cultWon",
    "party/machine/gameMachine.ts#unseat",
  ],
  law: {
    statement:
      "For every sequence of feeds, Denial of Command, rituals, Back to Lobby, Reset, leaving and creating a lobby, no event throws.",
    authority: decision,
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
      "endgame-error",
      trace.filter((x) => x.checkpoint === "error"),
      [],
    ) ?? pass,
  calibrations: actorFailure("endgame-error", "over"),
});
