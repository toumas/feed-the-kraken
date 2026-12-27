/**
 * This oracle owns how a voyage ends and how players walk out of one: the
 * host's Back to Lobby, the finished game after the Cult wins, a player
 * leaving at any moment, and the room a table leaves behind. It is checked
 * on the game state after every message, and owns those steps and guards in
 * party/machine/gameMachine.ts.
 *
 * ```ts
 * actor.send({ type: "BACK_TO_LOBBY", playerId: "p0" }) // → the lobby, every seat fresh, when p0 hosts, whatever the voyage waits for
 * actor.send({ type: "BACK_TO_LOBBY", playerId: "p3" }) // → nothing: p3 is not the host
 * actor.send({ type: "DENIAL_OF_COMMAND", playerId: "p2" }) // → nothing once the Cult has won
 * actor.send({ type: "LEAVE_LOBBY", playerId: "p4" }) // → p4 is gone, and whatever waited is cancelled naming p4
 * actor.send({ type: "LEAVE_LOBBY", playerId: "p5" }) // → the room is empty when p5 was the last player
 * actor.send({ type: "CREATE_LOBBY", playerId: "q0", code: "TEST" }) // → a fresh lobby with q0 its host
 * ```
 *
 * Why must a leave cancel what waits? A ritual waits for every player in
 * the game, a request for its target, a search or a stash for the Cult, and
 * the picks for every seat. A player who has walked out answers nothing, so
 * whatever waited on them would wait for good; and a voyage admits only the
 * players it started with, so a room whose players have all left would
 * refuse everyone who comes to its code.
 *
 * Three parts decide each state. The host: the first player still at the
 * table, as every phone here is online (the host oracle's law), who alone ends the voyage. The wait: the one ritual, quiz, request,
 * search, stash or pick the voyage is waiting on, if any. The table: the
 * players still in the room; when nobody is left, the room is empty.
 *
 * For every Back to Lobby the host sends during a voyage, everyone at the
 * table returns to the lobby with a fresh seat and no role, even if a request
 * is waiting or a ritual is running; the host stays the host, and nothing of
 * the voyage is kept; anyone else's Back to Lobby changes nothing (Decision
 * by Tuomas Ukkola, GitHub toumas, 2026-12-27). For every message after the Cult has won, only the
 * host's Back to Lobby or Reset and a player leaving change anything
 * ("the Cult Leader and all Cultists immediately win the game"). For every
 * leave by a player at the table, they are gone at once, and whatever waited
 * is cancelled as its own cancel would cancel it, naming the player who
 * left: a ritual, quiz, Cult search or stash shows "cancelled by" them, a
 * request is withdrawn, the picks return to the lobby, and nothing is used
 * up. For every room, when the last player leaves, the room is empty, and
 * the next player to create a lobby there gets a fresh one and hosts it.
 * For every sequence of these messages, no event throws. Decision by Tuomas
 * Ukkola (GitHub tuk-solita), 2026-12-20: these rules, an emptied room opens
 * again, and a leave always counts and cancels whatever was waiting.
 *
 * The model keeps the phase, the wait, who is at the table in seat order,
 * who is out, the feeds used, the Cult Leader's seat and each status a phone
 * reads (its state and cancel note), and predicts the phase, the table (each
 * player, whether they host, whether they are out), whether the deal is
 * kept (the roles, the Captain, the deal Reset restores), every status, what
 * is used up, whether the Cult won, and an empty room's code and counts. The driver starts six seats by hand;
 * unless the history stays in the picks, it deals them with the Cult Leader
 * on the history's seat. Each step is sent from its sender's seat: a cancel
 * calls the picks off, a feed is the request and the target's yes, a yes is
 * the asked player agreeing to the open request, a quiz is every player in
 * the game saying yes.
 *
 * Limits: the Cult's searches and stash are left while they gather players,
 * not during their quiz; a voyage is not started again from the lobby. Who
 * may Reset and what it restores are the deal and identity oracles'; the
 * role counts of the players who stay are the deal oracle's.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { Role } from "../machine/types";
import { actorFailure, histories, id, voyage } from "./voyage";

const decision =
  "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: these rules, an emptied room opens again, and a leave always counts and cancels whatever was waiting.";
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

// What a voyage can wait on, each opened by its own step.
const WAITS = [
  "ritual",
  "quiz",
  "ask",
  "tongue",
  "flog",
  "search",
  "cabin",
  "guns",
] as const;
type Wait = (typeof WAITS)[number];
type Kind =
  | Wait
  | "feed"
  | "deny"
  | "yes"
  | "no"
  | "cancel"
  | "lobby"
  | "reset"
  | "leave"
  | "stray"
  | "counts"
  | "create";
type Step = { kind: Kind; by: number; target: number };
type History = { leader: number; picking: boolean; steps: Step[] };
const seat0 = fc.integer({ min: 0, max: SEATS - 1 });
const arbitrary: fc.Arbitrary<History> = fc.record({
  leader: seat0,
  picking: fc.boolean(),
  steps: fc.array(
    fc.record({
      kind: fc.oneof(
        { arbitrary: fc.constant<Kind>("feed"), weight: 3 },
        { arbitrary: fc.constantFrom<Kind>(...WAITS), weight: 4 },
        { arbitrary: fc.constantFrom<Kind>("deny", "no", "cancel"), weight: 2 },
        { arbitrary: fc.constant<Kind>("yes"), weight: 2 },
        { arbitrary: fc.constant<Kind>("lobby"), weight: 2 },
        { arbitrary: fc.constant<Kind>("reset"), weight: 1 },
        { arbitrary: fc.constant<Kind>("leave"), weight: 4 },
        { arbitrary: fc.constant<Kind>("stray"), weight: 1 },
        { arbitrary: fc.constant<Kind>("counts"), weight: 1 },
        { arbitrary: fc.constant<Kind>("create"), weight: 1 },
      ),
      by: seat0,
      target: seat0,
    }),
    { maxLength: 30, size: "max" },
  ),
});
// Each move carries the law that reads its result, named from the plan.
type Move = { kind: Kind; by: string; target: string; at: string };
type Plan = { leader: number; picking: boolean; moves: Move[] };

// --- Model ------------------------------------------------------------------

type Phase = "picking" | "idle" | "waiting" | "over" | "lobby" | "empty";
// The statuses phones read, by what they belong to.
const KEYS = [
  "picks",
  "ritual",
  "search",
  "cabin",
  "guns",
  "ask",
  "flog",
  "tongue",
] as const;
type Key = (typeof KEYS)[number];
type State = {
  phase: Phase;
  wait: Wait | null;
  table: string[];
  out: string[];
  feeds: number;
  leader: string;
  starter: string;
  asked: string;
  status: Record<Key, string>;
  // How often each request has been carried out.
  done: Record<keyof typeof LIMIT, number>;
};
// How often a voyage allows each request that a yes carries out (removal and
// captain-search oracles).
const LIMIT = { search: 2, flog: 1, tongue: 1 };
const undone = { search: 0, flog: 0, tongue: 0 };
const isRequest = (kind: string | null): kind is keyof typeof LIMIT =>
  kind !== null && kind in LIMIT;
// A wait's status, and the state it shows while it waits.
const OPENS: Record<Wait, [Key, string]> = {
  ritual: ["ritual", "PENDING"],
  quiz: ["ritual", "ACTIVE"],
  ask: ["ask", "PENDING"],
  tongue: ["tongue", "PENDING"],
  flog: ["flog", "PENDING"],
  search: ["search", "PENDING"],
  cabin: ["cabin", "SETUP"],
  guns: ["guns", "WAITING_FOR_PLAYERS"],
};
const by_ = (p: string) => `CANCELLED actions.cancelledByPlayer|name:${p}`;
// Each wait's own cancel: a "no" or a Cult player's cancel names who
// cancelled; Feed the Kraken's request is marked cancelled; the other
// requests are withdrawn (party/machine/gameMachine.ts: cancelFeedTheKraken,
// clearFloggingStatus, clearOffWithTongueStatus,
// clearCaptainCabinSearchStatus).
const CANCELS: Record<Key, (p: string) => string> = {
  picks: by_,
  ritual: by_,
  cabin: by_,
  guns: by_,
  ask: () => "CANCELLED",
  search: () => "-",
  flog: () => "-",
  tongue: () => "-",
};
const none = () =>
  Object.fromEntries(KEYS.map((k) => [k, "-"])) as Record<Key, string>;

const begin = (leader: number, picking: boolean): State => ({
  phase: picking ? "picking" : "idle",
  wait: null,
  table: Array.from({ length: SEATS }, (_, i) => id(i)),
  out: [],
  feeds: 0,
  leader: id(leader),
  starter: "",
  asked: "",
  done: undone,
  status: { ...none(), picks: picking ? "SELECTING" : "COMPLETED" },
});
const dealt = (s: State) =>
  s.phase === "idle" || s.phase === "waiting" || s.phase === "over";
const inGame = (s: State, p: string) =>
  s.table.includes(p) && !s.out.includes(p);
const host = (s: State) => s.table[0];

// Whether a move is sent. Feeds, Denial of Command and every wait are
// opened between actions by players in the game, a request at another
// player in the game (the removal, eliminated, ritual and search oracles
// own the rest); after the Cult won anyone at the table sends anything; a
// "no" comes from the ritual's starter, a quiz once the ritual waits; a
// leave may come from anyone, at the table or not; a stranger creates a
// lobby once the room is empty, or tries to while the game is over.
function legal(s: State, { kind, by, target }: Omit<Move, "at">) {
  if (kind === "create") return s.phase === "empty" || s.phase === "over";
  if (kind === "leave") return true;
  // Counts edited in the lobby, more than the table seats, so that some are
  // left when the last player leaves.
  if (kind === "counts") return s.phase === "lobby" && by === host(s);
  if (!s.table.includes(by)) return false;
  if (s.phase === "over") return true;
  switch (kind) {
    case "no":
      return s.wait === "ritual" && by === s.starter;
    case "yes":
      return isRequest(s.wait);
    case "cancel":
      return s.phase === "picking";
    case "quiz":
      return s.wait === "ritual";
    case "lobby":
    case "reset":
      return true;
    case "deny":
    case "ritual":
    case "cabin":
    case "guns":
      return s.phase === "idle" && inGame(s, by);
    default:
      return (
        s.phase === "idle" &&
        inGame(s, by) &&
        inGame(s, target) &&
        by !== target &&
        (kind !== "feed" || s.feeds < 2) &&
        (!isRequest(kind) || s.done[kind] < LIMIT[kind])
      );
  }
}

// The voyage's start: every seat at the table back in the game, no feeds,
// nothing waiting.
const fresh = (s: State, phase: Phase): State => ({
  ...s,
  phase,
  wait: null,
  out: [],
  feeds: 0,
  done: undone,
});

function leave(s: State, by: string): State {
  if (!s.table.includes(by)) return s;
  const table = s.table.filter((p) => p !== by);
  // Nobody left: the room is empty and keeps nothing of what it held.
  if (table.length === 0)
    return { ...fresh(s, "empty"), table, status: none() };
  const gone = { ...s, table, out: s.out.filter((p) => p !== by) };
  // The picks return to the lobby, cancelled by who left.
  if (s.phase === "picking")
    return { ...gone, phase: "lobby", status: { ...s.status, picks: by_(by) } };
  if (!s.wait) return gone;
  const [key] = OPENS[s.wait];
  return {
    ...gone,
    phase: "idle",
    wait: null,
    status: { ...s.status, [key]: CANCELS[key](by) },
  };
}

// One message's effect, by the laws.
function step(s: State, m: Omit<Move, "at">): State {
  const { kind, by, target } = m;
  if (kind === "leave") return leave(s, by);
  if (kind === "counts") return s;
  if (kind === "create")
    return s.phase === "empty"
      ? { ...fresh(s, "lobby"), table: [STRANGER], status: none() }
      : s;
  // Only the host ends a voyage, whatever it waits for.
  if (kind === "lobby")
    return by === host(s) && dealt(s)
      ? { ...fresh(s, "lobby"), status: none() }
      : s;
  // Reset keeps the picks that made the deal it restores.
  if (kind === "reset")
    return by === host(s) && dealt(s)
      ? { ...fresh(s, "idle"), status: { ...none(), picks: s.status.picks } }
      : s;
  // After the Cult won, nothing else changes anything.
  if (s.phase === "over") return s;
  switch (kind) {
    // Anyone picking may call the picks off: back to the lobby, naming them.
    case "cancel":
      return { ...s, phase: "lobby", status: { ...s.status, picks: by_(by) } };
    case "feed":
      return {
        ...s,
        out: [...s.out, target],
        feeds: s.feeds + 1,
        phase: target === s.leader ? "over" : s.phase,
        status: { ...s.status, ask: "COMPLETED" },
      };
    case "deny":
      return { ...s, out: [...s.out, by] };
    case "no":
      return {
        ...s,
        phase: "idle",
        wait: null,
        status: { ...s.status, ritual: by_(by) },
      };
    // The asked player agrees: it is done, and no longer waits.
    case "yes": {
      const what = s.wait as keyof typeof LIMIT;
      return {
        ...s,
        phase: "idle",
        wait: null,
        done: { ...s.done, [what]: s.done[what] + 1 },
        status: { ...s.status, [what]: "COMPLETED" },
      };
    }
    default: {
      const [key, shown] = OPENS[kind as Wait];
      return {
        ...s,
        phase: "waiting",
        wait: kind as Wait,
        starter: kind === "ritual" ? by : s.starter,
        asked: target,
        status: { ...s.status, [key]: shown },
      };
    }
  }
}

function record(s: State) {
  return {
    // An empty room shows no code and the counts of a table without players.
    room:
      s.phase === "empty"
        ? ["", { SAILOR: 0, PIRATE: 0, CULT_LEADER: 1, CULTIST: 0 }]
        : null,
    phase: s.phase === "waiting" ? s.wait : s.phase,
    table: s.table.map((p) => [p, p === host(s), s.out.includes(p)]),
    // The roles, the Captain and the deal Reset restores.
    deal: Array(3).fill(dealt(s)),
    status: s.status,
    // Rituals finished, feeds, searches; flogging, tongue, Cult search and
    // stash used: a cancel uses up none of them.
    used: [
      0,
      s.feeds,
      s.done.search,
      s.done.flog > 0,
      s.done.tongue > 0,
      false,
      false,
    ],
    won: s.phase === "over",
  };
}

// The law that reads each message's result: Back to Lobby's own, the
// finished game's for anything else sent after the Cult won, a leave's,
// and the empty room's for the last leave and a new lobby.
function checkpointOf(before: State, m: Omit<Move, "at">) {
  if (m.kind === "lobby") return "lobby";
  if (m.kind === "leave")
    return before.table.length === 1 && before.table[0] === m.by
      ? "empty"
      : "leave";
  if (before.phase === "over") return "over";
  return m.kind === "create" ? "empty" : "step";
}

function resolve(h: History): Plan {
  const moves: Move[] = [];
  let s = begin(h.leader, h.picking);
  for (const x of h.steps) {
    // A stray leave is a leave by a stranger who never held a seat.
    const by =
      x.kind === "create" || x.kind === "stray"
        ? STRANGER
        : x.kind === "yes"
          ? s.asked
          : id(x.by);
    const kind = x.kind === "stray" ? "leave" : x.kind;
    const move = { kind, by, target: id(x.target) };
    if (!legal(s, move)) continue;
    moves.push({ ...move, at: checkpointOf(s, move) });
    s = step(s, move);
  }
  return { leader: h.leader, picking: h.picking, moves };
}

function model({ leader, picking, moves }: Plan) {
  let s = begin(leader, picking);
  return moves.map((m): [string, unknown] => {
    s = step(s, m);
    return [m.at, record(s)];
  });
}

// --- Driver -----------------------------------------------------------------

const PHASES: [string, object][] = [
  ["picking", { playing: "roleSelection" }],
  ["idle", { playing: "idle" }],
  ["ritual", { playing: { conversion: "pending" } }],
  ["quiz", { playing: { conversion: "active" } }],
  ["ask", { playing: "feedTheKraken" }],
  ["tongue", { playing: "offWithTongueAction" }],
  ["flog", { playing: "floggingAction" }],
  ["search", { playing: "cabinSearchAction" }],
  ["cabin", { playing: { cultCabinSearch: "setup" } }],
  ["guns", { playing: { gunsStash: "waiting" } }],
  ["over", { playing: "over" }],
  ["lobby", { lobby: "waiting" }],
  ["empty", { lobby: "empty" }],
];
const REQUESTS = {
  ask: "FEED_THE_KRAKEN_REQUEST",
  tongue: "OFF_WITH_TONGUE_REQUEST",
  flog: "FLOGGING_REQUEST",
  search: "CABIN_SEARCH_REQUEST",
} as const;

function driver(
  { leader, picking, moves }: Plan,
  observe: (c: string, v: unknown) => void,
) {
  voyage(SEATS, true, observe, (actor) => {
    const roles = [...deck];
    [roles[0], roles[leader]] = [roles[leader], roles[0]];
    if (!picking)
      roles.forEach((role, i) => {
        actor.send({ type: "SELECT_ROLE", playerId: id(i), role });
        actor.send({ type: "CONFIRM_ROLE", playerId: id(i) });
      });
    const shown = (x?: { state: string; cancellationReason?: string }) =>
      x
        ? [x.state, x.cancellationReason]
            .filter((y) => y !== undefined)
            .join(" ")
        : "-";
    const snap = () => {
      const s = actor.getSnapshot();
      const c = s.context;
      return {
        room: s.matches({ lobby: "empty" }) ? [c.code, c.roleCounts] : null,
        phase:
          PHASES.find(([, v]) => s.matches(v as never))?.[0] ??
          JSON.stringify(s.value),
        table: c.players.map((p) => [p.id, p.isHost, p.isEliminated]),
        deal: [c.assignments, c.captainId, c.originalRoles].map(
          (x) => x !== undefined,
        ),
        status: {
          picks: shown(c.roleSelectionStatus),
          ritual: shown(c.conversionStatus),
          search: shown(c.captainCabinSearchStatus),
          cabin: shown(c.cabinSearchStatus),
          guns: shown(c.gunsStashStatus),
          ask: shown(c.feedTheKrakenStatus),
          flog: shown(c.floggingStatus),
          tongue: shown(c.offWithTongueStatus),
        },
        used: [
          c.conversionCount,
          c.feedTheKrakenCount,
          c.cabinSearchCount,
          c.isFloggingUsed,
          c.isOffWithTongueUsed,
          c.isCultCabinSearchUsed,
          c.isGunsStashUsed,
        ],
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
      } else if (
        kind === "ask" ||
        kind === "tongue" ||
        kind === "flog" ||
        kind === "search"
      )
        actor.send({
          type: REQUESTS[kind],
          playerId: by,
          targetPlayerId: target,
        } as never);
      else if (kind === "yes")
        // Only the answer to the open request counts.
        for (const type of [
          "CABIN_SEARCH_RESPONSE",
          "FLOGGING_CONFIRMATION_RESPONSE",
          "OFF_WITH_TONGUE_RESPONSE",
        ])
          actor.send({ type, playerId: by, confirmed: true } as never);
      else if (kind === "deny")
        actor.send({ type: "DENIAL_OF_COMMAND", playerId: by });
      else if (kind === "cancel")
        actor.send({ type: "CANCEL_ROLE_SELECTION", playerId: by });
      else if (kind === "ritual")
        actor.send({ type: "START_CONVERSION", initiatorId: by });
      else if (kind === "no" || kind === "quiz")
        for (const p of kind === "no"
          ? [by]
          : actor
              .getSnapshot()
              .context.players.filter((x) => !x.isEliminated)
              .map((x) => x.id))
          actor.send({
            type: "RESPOND_CONVERSION",
            playerId: p,
            accept: kind === "quiz",
          });
      else if (kind === "cabin")
        actor.send({ type: "START_CULT_CABIN_SEARCH", initiatorId: by });
      else if (kind === "guns")
        actor.send({ type: "START_CULT_GUNS_STASH", initiatorId: by });
      else if (kind === "counts")
        actor.send({
          type: "SET_ROLE_COUNTS",
          playerId: by,
          counts: { SAILOR: 9, PIRATE: 9, CULT_LEADER: 1, CULTIST: 9 },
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
const game = (steps: Step[], leader = 1, picking = false): History => ({
  leader,
  picking,
  steps,
});
const cases: Record<string, History> = {
  guest: game([s("deny", 4), s("lobby", 3), s("lobby", 0)]),
  // Whatever the voyage waits for, only the host's word ends it.
  ...Object.fromEntries(
    WAITS.map((wait) => [
      `during the ${wait}`,
      game([
        ...(wait === "quiz" ? [s("ritual", 2)] : []),
        s(wait, 2, 3),
        s("lobby", 3),
        s("lobby", 0),
      ]),
    ]),
  ),
  "new host": game([s("feed", 2, 3), s("leave", 0), s("lobby", 1)]),
  over: game([
    s("feed", 2, 1),
    s("deny", 3),
    s("feed", 4, 5),
    s("ritual", 2),
    s("lobby", 3),
    s("reset", 4),
    s("create"),
    s("reset", 0),
  ]),
  "over to lobby": game([s("feed", 0, 4), s("lobby", 0)], 4),
  "left over": game([s("feed", 2, 1), s("leave", 3), s("leave", 0)]),
  "left the ritual": game([s("ritual", 2), s("leave", 4)]),
  "left the quiz": game([s("ritual", 2), s("quiz"), s("leave", 2)]),
  "left the ask": game([s("ask", 2, 3), s("leave", 0)]),
  "left the tongue": game([s("tongue", 2, 3), s("leave", 3)]),
  "left the flog": game([s("flog", 2, 3), s("leave", 2)]),
  "left the search": game([s("search", 2, 3), s("leave", 5)]),
  "left the cabin": game([s("cabin", 2), s("leave", 1)]),
  "left the guns": game([s("guns", 2), s("leave", 4)]),
  // What is done is not waiting, so a leave leaves it be.
  "left after answers": game([
    s("search", 2, 3),
    s("yes"),
    s("flog", 2, 4),
    s("yes"),
    s("tongue", 3, 2),
    s("yes"),
    s("leave", 5),
  ]),
  "left the picks": game([s("leave", 3), s("leave", 3)], 1, true),
  "stray in the picks": game([s("stray", 0), s("leave", 3)], 1, true),
  "emptied voyage": game([s("deny", 3), ...everyoneLeaves, s("create")]),
  // The last player at the table opens a ritual, then leaves it.
  "emptied wait": game([
    ...everyoneLeaves.slice(0, 5),
    s("ritual", 5),
    s("leave", 5),
    s("create"),
  ]),
  "emptied finish": game([s("feed", 0, 2), ...everyoneLeaves, s("create")], 2),
  // The picks called off, then the lobby left: a new lobby shows no old
  // cancel note, and the empty room no old counts.
  "emptied lobby": game(
    [s("cancel", 2), s("counts"), ...everyoneLeaves, s("create")],
    1,
    true,
  ),
};

function reached({ leader, picking, moves }: Plan) {
  const out = new Set<string>();
  let emptied = "";
  let state = begin(leader, picking);
  for (const m of moves) {
    const before = state;
    state = step(state, m);
    if (m.kind === "lobby" && dealt(before) && m.by !== host(before))
      out.add("guest");
    if (m.kind === "lobby" && before.wait) out.add(`during the ${before.wait}`);
    if (state.phase === "lobby" && m.kind === "lobby" && m.by !== id(0))
      out.add("new host");
    if (m.at === "over" && state === before) out.add("over");
    if (before.phase === "over" && state.phase === "lobby")
      out.add("over to lobby");
    if (m.at === "leave" && before.phase === "over") out.add("left over");
    if (m.at === "leave" && before.wait) out.add(`left the ${before.wait}`);
    if (m.at === "leave" && Object.values(before.done).every((n) => n > 0))
      out.add("left after answers");
    if (m.at === "leave" && before.phase === "picking")
      out.add(
        before.table.includes(m.by) ? "left the picks" : "stray in the picks",
      );
    if (state.phase === "empty" && before.phase !== "empty")
      emptied =
        before.phase === "over"
          ? "finish"
          : before.phase === "lobby"
            ? "lobby"
            : before.wait
              ? "wait"
              : "voyage";
    if (m.kind === "create" && before.phase === "empty")
      out.add(`emptied ${emptied}`);
  }
  return [...out];
}

// --- Laws -------------------------------------------------------------------

const LIMITS =
  "Six seats, dealt by hand or still picking. The Cult's searches and stash are left while they gather players, not during their quiz; a voyage is not started again from the lobby. Reset's own rules are the deal and identity oracles'; the role counts of players who stay are the deal oracle's.";

const laws = [
  [
    "endgame-lobby",
    "lobby",
    "For every Back to Lobby the host sends during a voyage, everyone at the table returns to the lobby with a fresh seat and no role, even if a request is waiting or a ritual is running; the host stays the host, and nothing of the voyage is kept; anyone else's Back to Lobby changes nothing.",
    `${decision} Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: everyone returns to the lobby even if a request is waiting or a ritual is running. The Back to Lobby button shows only to the host (app/components/views/GameView.tsx).`,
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
    "endgame-leave",
    "leave",
    "For every leave by a player at the table, they are gone at once, and whatever waited is cancelled as its own cancel would cancel it, naming the player who left: a ritual, quiz, Cult search or stash shows them as cancelling it, a request is withdrawn, the picks return to the lobby, and nothing is used up; a leave from anyone else changes nothing.",
    `${decision} Each wait's own cancel: RESPOND_CONVERSION's no, CANCEL_CULT_CABIN_SEARCH, CANCEL_CULT_GUNS_STASH, CANCEL_REMOVAL_REQUEST and CANCEL_ROLE_SELECTION.`,
    "left the ritual",
  ],
  [
    "endgame-empty",
    "empty",
    "For every room, when the last player leaves, the room is empty, and the next player to create a lobby there gets a fresh one and hosts it.",
    `${decision}`,
    "emptied voyage",
  ],
] as const;

for (const [law, at, statement, authority, history] of laws) {
  oracleProperty<History, [string, unknown][], Plan>({
    id: law,
    owns: [
      "party/machine/gameMachine.ts#gameMachine",
      "party/machine/gameMachine.ts#endVoyage",
      "party/machine/gameMachine.ts#cultWon",
      "party/machine/gameMachine.ts#unseat",
      "party/machine/gameMachine.ts#walkOut",
      "party/machine/gameMachine.ts#lastPlayerLeaving",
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
              ? { ...x, value: { ...(x.value as object), phase: "wrong" } }
              : x,
          ),
      },
    ],
  });
}

oracleProperty<History, [string, unknown][], Plan>({
  id: "endgame-error",
  owns: [
    "party/machine/gameMachine.ts#gameMachine",
    "party/machine/gameMachine.ts#endVoyage",
    "party/machine/gameMachine.ts#cultWon",
    "party/machine/gameMachine.ts#unseat",
    "party/machine/gameMachine.ts#walkOut",
    "party/machine/gameMachine.ts#lastPlayerLeaving",
  ],
  law: {
    statement:
      "For every sequence of feeds, Denial of Command, rituals, quizzes, requests, Cult searches and stashes, Back to Lobby, Reset, leaving and creating a lobby, no event throws.",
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
