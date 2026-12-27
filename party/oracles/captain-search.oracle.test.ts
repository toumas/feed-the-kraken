/**
 * This oracle owns the Captain's Cabin Search: who can search whom, how the
 * searched player's answer, the searcher's cancel or the host's call-off
 * settles it, what a search
 * reveals, and how many searches a game allows. It owns the search's steps
 * and guards in gameMachine and the answer rule in prompts.ts.
 *
 * ```ts
 * actor.send({ type: "CABIN_SEARCH_REQUEST", playerId: "p0", targetPlayerId: "p0" }) // → nothing: not another player
 * actor.send({ type: "CABIN_SEARCH_REQUEST", playerId: "p0", targetPlayerId: "p1" }) // → p1 is asked
 * actor.send({ type: "CABIN_SEARCH_RESPONSE", playerId: "p1", confirmed: true })
 * // → p0 sees p1's role, p1 can no longer be converted, 1 of 2 searches used
 * actor.send({ type: "CANCEL_REMOVAL_REQUEST", playerId: "p0" }) // → the searcher or the host calls off a waiting search, nothing used
 * ```
 *
 * Why does a bad target matter so much? While a search waits, nothing else
 * in the game moves until the target answers or someone calls it off. A search of a seat that nobody holds can
 * never be answered.
 *
 * Two parts decide everything: the open search (who searches whom) and the
 * searches done. The count is how many are done, and the protected players
 * are the ones searched.
 *
 * For every request, the target is asked only when nothing waits, the
 * searcher is a player still in the game with searches left, and the target
 * is another player still in the game; any other request changes nothing.
 * The rulebook's Cabin Search: "The captain chooses another player"; the
 * target picker offers only other players still in the game
 * (app/components/PlayerSelectionList.tsx:85, :92); Decision by Tuomas
 * Ukkola (GitHub tuk-solita), 2026-12-18: a search only of another player
 * still in the game.
 * For every open search, nothing but the target's answer, the host's
 * call-off, Reset Game and Back to Lobby changes the game: another request,
 * Denial of Command and a ritual wait.
 * For every yes, the search completes with the target's role and original
 * role for the searcher, the target becomes unconvertible ("A player
 * affected by the Cabin Search can not be turned into a Cultist anymore"),
 * and one search is used; searching the same player again is allowed and
 * counts again (Decision by Tuomas Ukkola, GitHub tuk-solita, 2026-12-18).
 * For every no, or a call-off by the searcher or the host, the search is
 * gone and nothing is used (gameMachine.test.ts "should clear
 * captainCabinSearchStatus when denied"; Decision by Tuomas Ukkola, GitHub
 * tuk-solita, 2026-12-18: the target may refuse, so a player cannot be
 * trolled by a search; the searcher can cancel their own wait, and the host
 * can call off a waiting search, even when out of the game, in case the
 * searcher's phone dies). A call-off from anyone else changes nothing. An
 * answer from
 * anyone but the target changes nothing (prompts.ts "Only the player a
 * prompt asked may answer it").
 * For every game, at most two searches complete (gameMachine.test.ts:1287;
 * GameView.tsx:429; Decision by Tuomas Ukkola, GitHub tuk-solita,
 * 2026-12-18: the ship cannot pass more than two Cabin Search spots).
 * Reset Game starts the same deal over and Back to Lobby ends it: either
 * way no search is open, none is used, nobody is protected.
 * For every valid sequence the machine processes each event without error.
 *
 * The model reads only the history: five seats on a manual deal of the Cult
 * Leader, a Pirate and three Sailors rotated to any seat, up to two seats
 * eliminated first (the host's included), then requests from any seat to any
 * seat or to a seat nobody holds, answers from the target or anyone else,
 * call-offs from the searcher, the host or anyone else, other play messages
 * while a search
 * waits, Reset Game and Back to Lobby. After every step the driver records
 * the phase, the search status, the count and the protected players, and the
 * check compares each step with the model under the law that decides it.
 *
 * Limits: no conversion happens, so the role and the original role are the
 * same; who sees the result is the visibility oracle's; requests from
 * eliminated players are also the eliminated oracle's. GameServer's sockets
 * are not driven.
 */
import {
  differs,
  type Observation,
  oracleProperty,
  pass,
} from "@tanstack/oracles";
import * as fc from "fast-check";
import type { Role } from "../machine/types";
import { histories, id, voyage } from "./voyage";

const SEATS = 5;
// A target index that names a seat nobody holds.
const GHOST = SEATS;
// Five seats deal the Cult Leader, a Pirate and three Sailors (rulebook,
// 5 player rules); `turn` rotates the deal around the table.
const deck: Role[] = ["CULT_LEADER", "PIRATE", "SAILOR", "SAILOR", "SAILOR"];
const role = (turn: number, seat: number) => deck[(seat + turn) % SEATS];
const seat = (n: number) => (n === GHOST ? "p9" : id(n));

const kinds = ["ask", "answer", "calloff", "other", "reset", "lobby"] as const;
type Kind = (typeof kinds)[number];
// [kind, the sender's seat, the target seat or a flag].
type Step = [Kind, number, number];
type History = { turn: number; out: number[]; steps: Step[] };

const step: fc.Arbitrary<Step> = fc.tuple(
  fc.constantFrom<Kind>(...kinds),
  fc.integer({ min: 0, max: SEATS - 1 }),
  fc.integer({ min: 0, max: GHOST }),
);
const arbitrary: fc.Arbitrary<History> = fc.record({
  turn: fc.integer({ min: 0, max: SEATS - 1 }),
  out: fc.uniqueArray(fc.integer({ min: 0, max: SEATS - 1 }), {
    maxLength: 2,
  }),
  steps: fc.array(step, { maxLength: 14, size: "max" }),
});

const laws = [
  "target",
  "waiting",
  "yes",
  "no",
  "answerer",
  "calloff",
  "twice",
  "limit",
  "reset",
  "crash",
] as const;
type Law = (typeof laws)[number];

type Status = {
  searcherId: string;
  targetPlayerId: string;
  state: "PENDING" | "COMPLETED";
  result?: { role: Role; originalRole: Role };
};
// What the driver records after each step.
type Seen = {
  phase: string;
  status: Status | null;
  count: number;
  protected: string[];
};
type Walked = {
  event: Record<string, unknown>;
  law: Law;
  state: string;
  expected: Seen;
};

// The model: the open search and the searches done, advanced by the history
// alone. Each step names the law that decides it and the state it enters.
// Legality lives here too: a play message other than a search step is sent
// only while a search waits, where it must change nothing, and nothing is
// sent after Back to Lobby.
function walk({ turn, out: eliminated, steps }: History): Walked[] {
  const out = new Set(eliminated);
  const searched = new Set<number>();
  let open: { searcher: number; target: number } | null = null;
  let shown: Status | null = null;
  let done = 0;
  let lobby = false;
  const walked: Walked[] = [];
  const alive = (s: number) => s !== GHOST && !out.has(s);
  for (const [kind, by, arg] of steps) {
    if (lobby) break;
    let law: Law;
    let state: string;
    let event: Record<string, unknown>;
    if (kind === "ask") {
      event = {
        type: "CABIN_SEARCH_REQUEST",
        playerId: id(by),
        targetPlayerId: seat(arg),
      };
      if (open) [law, state] = ["waiting", "busy"];
      else if (!alive(by)) [law, state] = ["target", "deadSearcher"];
      else if (arg === by) [law, state] = ["target", "self"];
      else if (arg === GHOST) [law, state] = ["target", "ghost"];
      else if (!alive(arg)) [law, state] = ["target", "gone"];
      else if (done >= 2) [law, state] = ["limit", "limit"];
      else {
        [law, state] = searched.has(arg)
          ? ["twice", "again"]
          : ["target", "asked"];
        open = { searcher: by, target: arg };
        shown = {
          searcherId: id(by),
          targetPlayerId: id(arg),
          state: "PENDING",
        };
      }
    } else if (kind === "answer") {
      const yes = arg % 2 === 1;
      event = {
        type: "CABIN_SEARCH_RESPONSE",
        playerId: id(by),
        searcherId: id(open?.searcher ?? 0),
        confirmed: yes,
      };
      if (!open) [law, state] = ["answerer", "unasked"];
      else if (open.target !== by) [law, state] = ["answerer", "stranger"];
      else if (!yes) {
        [law, state] = ["no", "no"];
        open = null;
        shown = null;
      } else {
        const { searcher, target } = open;
        [law, state] = searched.has(target)
          ? ["twice", "twice"]
          : ["yes", "yes"];
        searched.add(target);
        done++;
        open = null;
        shown = {
          searcherId: id(searcher),
          targetPlayerId: id(target),
          state: "COMPLETED",
          result: {
            role: role(turn, target),
            originalRole: role(turn, target),
          },
        };
      }
    } else if (kind === "calloff") {
      event = { type: "CANCEL_REMOVAL_REQUEST", playerId: id(by) };
      law = "calloff";
      if (!open) state = "idleCalloff";
      else if (by !== 0 && by !== open.searcher) state = "guestCalloff";
      else {
        state =
          by === open.searcher
            ? "searcherCalloff"
            : out.has(0)
              ? "deadHostCalloff"
              : "hostCalloff";
        open = null;
        shown = null;
      }
    } else if (kind === "other") {
      if (!open) continue;
      [law, state] = ["waiting", "other"];
      event = [
        {
          type: "FLOGGING_REQUEST",
          playerId: id(by),
          targetPlayerId: id(arg % SEATS),
        },
        { type: "DENIAL_OF_COMMAND", playerId: id(by) },
        { type: "START_CONVERSION", initiatorId: id(by) },
      ][arg % 3];
    } else if (kind === "reset") {
      // The host resets; Reset Game starts the same deal over.
      event = { type: "RESET_GAME", playerId: id(0) };
      [law, state] = ["reset", open ? "waitingReset" : "reset"];
      out.clear();
      searched.clear();
      open = null;
      shown = null;
      done = 0;
    } else {
      event = { type: "BACK_TO_LOBBY", playerId: id(0) };
      [law, state] = ["reset", open ? "waitingLobby" : "lobby"];
      open = null;
      lobby = true;
      searched.clear();
      shown = null;
      done = 0;
    }
    walked.push({
      event,
      law,
      state,
      expected: {
        phase: lobby ? "lobby" : open ? "cabinSearchAction" : "idle",
        status: shown,
        count: done,
        protected: [...searched].sort().map(id),
      },
    });
  }
  return walked;
}

// Each boundary from the probes, written as a history the arbitrary can
// generate.
const ask = (by: number, target: number): Step => ["ask", by, target];
const answer = (by: number, yes: boolean): Step => ["answer", by, yes ? 1 : 0];
const cases: Record<string, History> = {
  asked: { turn: 0, out: [], steps: [ask(0, 1)] },
  self: { turn: 0, out: [], steps: [ask(0, 0), ask(0, 1)] },
  ghost: { turn: 1, out: [], steps: [ask(2, GHOST), ask(2, 3)] },
  gone: { turn: 2, out: [3], steps: [ask(1, 3), ask(1, 4), answer(4, true)] },
  deadSearcher: { turn: 0, out: [1], steps: [ask(1, 2), ask(2, 1)] },
  busy: { turn: 0, out: [], steps: [ask(0, 1), ask(2, 3), answer(1, true)] },
  other: {
    turn: 3,
    out: [],
    steps: [
      ask(1, 2),
      ["other", 3, 0],
      ["other", 3, 1],
      ["other", 3, 2],
      ["other", 3, 3],
      answer(2, false),
    ],
  },
  yes: {
    turn: 4,
    out: [],
    steps: [ask(3, 0), answer(3, true), answer(0, true)],
  },
  no: { turn: 0, out: [], steps: [ask(0, 2), answer(2, false), ask(0, 2)] },
  stranger: {
    turn: 0,
    out: [],
    steps: [ask(0, 1), answer(2, true), answer(0, true)],
  },
  unasked: { turn: 0, out: [], steps: [answer(1, true), answer(0, false)] },
  hostCalloff: {
    turn: 0,
    out: [],
    steps: [ask(1, 2), ["calloff", 0, 0], ask(1, 2)],
  },
  guestCalloff: {
    turn: 0,
    out: [],
    steps: [ask(1, 2), ["calloff", 2, 0], ["calloff", 3, 0]],
  },
  searcherCalloff: {
    turn: 0,
    out: [],
    steps: [ask(1, 2), ["calloff", 1, 0], ask(1, 2)],
  },
  idleCalloff: { turn: 0, out: [], steps: [["calloff", 0, 0], ask(1, 2)] },
  deadHostCalloff: { turn: 1, out: [0], steps: [ask(1, 2), ["calloff", 0, 0]] },
  again: { turn: 0, out: [], steps: [ask(0, 1), answer(1, true), ask(2, 1)] },
  twice: {
    turn: 2,
    out: [],
    steps: [ask(0, 1), answer(1, true), ask(2, 1), answer(1, true)],
  },
  limit: {
    turn: 0,
    out: [],
    steps: [ask(0, 1), answer(1, true), ask(0, 2), answer(2, true), ask(3, 4)],
  },
  reset: {
    turn: 1,
    out: [4],
    steps: [
      ask(0, 1),
      answer(1, true),
      ask(0, 2),
      answer(2, true),
      ["reset", 0, 0],
      ask(0, 4),
      answer(4, true),
    ],
  },
  waitingReset: {
    turn: 0,
    out: [],
    steps: [ask(0, 1), ["reset", 0, 0], ask(0, 1)],
  },
  waitingLobby: {
    turn: 0,
    out: [],
    steps: [ask(0, 1), ["lobby", 0, 0]],
  },
  lobby: {
    turn: 0,
    out: [],
    steps: [ask(0, 1), answer(1, true), ["lobby", 0, 0], ask(0, 2)],
  },
};

// The history each law's calibration corrupts: one where that law decides a
// step.
const calibrated: Record<Law, string> = {
  target: "asked",
  waiting: "other",
  yes: "yes",
  no: "no",
  answerer: "stranger",
  calloff: "hostCalloff",
  twice: "twice",
  limit: "limit",
  reset: "reset",
  crash: "asked",
};

const phaseOf = (value: unknown): string => {
  const v = value as Record<string, unknown>;
  return typeof v.playing === "string" ? v.playing : Object.keys(v)[0];
};

for (const [law, statement, authority] of [
  [
    "target",
    "For every request when nothing waits, the target is asked exactly when the searcher is a player still in the game with searches left and the target is another player still in the game; any other request changes nothing.",
    'Rulebook, Cabin Search: "The captain chooses another player"; app/components/PlayerSelectionList.tsx:85, :92. Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: a search only of another player still in the game.',
  ],
  [
    "waiting",
    "For every open search, another request, Denial of Command or a ritual changes nothing.",
    "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: while a search waits for an answer, other requests are ignored.",
  ],
  [
    "yes",
    "For every yes from the target, the search completes with the target's role and original role, the target becomes unconvertible and one search is used.",
    'gameMachine.test.ts "should complete search when confirmed"; rulebook, Cabin Search: "A player affected by the Cabin Search can not be turned into a Cultist anymore."',
  ],
  [
    "no",
    "For every no from the target, the search is gone and nothing is used.",
    'gameMachine.test.ts "should clear captainCabinSearchStatus when denied". Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: the target may refuse, so nobody can be trolled by a search.',
  ],
  [
    "answerer",
    "For every answer from anyone but the target of an open search, nothing changes.",
    'party/machine/prompts.ts: "Only the player a prompt asked may answer it."',
  ],
  [
    "calloff",
    "For every call-off, the searcher's or the host's closes an open search like a no, even when the host is out of the game; anyone else's, or one with nothing open, changes nothing.",
    "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: the searcher can cancel their own wait and the host can call off a waiting search, and nothing is used up; the host runs the table even when out of the game, in case the searcher's phone dies.",
  ],
  [
    "twice",
    "For every search of a player searched before, it is asked, completes and counts like any other.",
    "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: the same player can be searched again, and each search counts toward the limit.",
  ],
  [
    "limit",
    "For every game, a request after two completed searches changes nothing.",
    "gameMachine.test.ts:1287; app/components/GameView.tsx:429. Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: two searches, because the ship cannot pass more than two Cabin Search spots.",
  ],
  [
    "reset",
    "For every Reset Game, the same deal starts over with no search open or used and nobody protected; Back to Lobby ends the game the same way, also while a search waits.",
    'Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: everyone returns to the lobby even if a request is waiting. gameMachine.test.ts "should reset all action flags and counts on RESET_GAME"; resetGame "Clear all game status fields (matching backToLobby)".',
  ],
  [
    "crash",
    "For every valid sequence, the machine processes each event without error.",
    "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: the game never crashes, whatever is sent.",
  ],
] as const satisfies ReadonlyArray<readonly [Law, string, string]>) {
  const name = `captain-search-${law}`;
  oracleProperty<History, Walked[]>({
    id: name,
    owns: [
      "party/machine/gameMachine.ts#gameMachine",
      "party/machine/gameMachine.ts#canAsk",
      "party/machine/gameMachine.ts#isAsker",
      "party/machine/gameMachine.ts#askCabinSearch",
      "party/machine/gameMachine.ts#completeCabinSearch",
      "party/machine/gameMachine.ts#cabinSearchNotAtLimit",
      "party/machine/gameMachine.ts#isConfirmed",
      "party/machine/gameMachine.ts#isHost",
      "party/machine/prompts.ts#isAsker",
      "party/machine/prompts.ts#isPromptedPlayer",
    ],
    law: {
      statement,
      authority,
      limits:
        "Five seats, a manual deal, up to two seats eliminated before the first step, no conversion (role equals original role). Back to Lobby ends the history. Who sees the result and GameServer's sockets are not covered.",
    },
    histories: histories(arbitrary, cases),
    model: (h) => walk(h),
    reached: (h) => walk(h).map((w) => w.state),
    driver(h, observe) {
      voyage(
        SEATS,
        true,
        observe,
        (actor) => {
          for (const [i] of deck.entries()) {
            const playerId = id(i);
            actor.send({
              type: "SELECT_ROLE",
              playerId,
              role: role(h.turn, i),
            });
            actor.send({ type: "CONFIRM_ROLE", playerId });
          }
          for (const s of h.out)
            actor.send({ type: "DENIAL_OF_COMMAND", playerId: id(s) });
          for (const w of walk(h)) {
            actor.send(w.event as Parameters<typeof actor.send>[0]);
            const snapshot = actor.getSnapshot();
            const c = snapshot.context;
            observe("step", {
              phase: phaseOf(snapshot.value),
              status: c.captainCabinSearchStatus ?? null,
              count: c.cabinSearchCount,
              protected: c.players
                .filter((p) => p.isUnconvertible)
                .map((p) => p.id)
                .sort(),
            });
          }
        },
        0.25,
        false,
        id,
        // The deck needs the 3-Sailor composition of the two the table allows.
        { SAILOR: 3, PIRATE: 1, CULT_LEADER: 1, CULTIST: 0 },
      );
    },
    check(_h, trace, expected) {
      const errors = trace.filter((o) => o.checkpoint === "error");
      const seen = trace.filter((o) => o.checkpoint === "step");
      const mine = (list: readonly unknown[]) =>
        list.filter((_, i) => expected[i]?.law === law);
      return (
        differs("error", name, errors, []) ??
        (law === "crash"
          ? differs("step", name, seen.length, expected.length)
          : differs(
              "step",
              name,
              mine(seen.map((o) => o.value)),
              mine(expected.map((w) => w.expected)),
            )) ??
        pass
      );
    },
    calibrations: [
      {
        name: `wrong ${law}`,
        law: name,
        history: { constructed: calibrated[law] },
        corrupt: (trace: readonly Observation[]) =>
          law === "crash"
            ? [...trace, { checkpoint: "error", value: "failure" }]
            : trace.map((o) =>
                o.checkpoint === "step"
                  ? {
                      checkpoint: "step",
                      value: { ...(o.value as Seen), count: 7 },
                    }
                  : o,
              ),
      },
    ],
  });
}
