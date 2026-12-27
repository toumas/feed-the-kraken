/**
 * This oracle owns how players are removed: Feed the Kraken, Off with the
 * Tongue and flogging. It owns who can be asked, how the asked player's
 * answer settles a request, what each action does, and how often each one
 * can be used. It owns the three actions' steps and guards in gameMachine
 * and the answer rule in prompts.ts.
 *
 * ```ts
 * actor.send({ type: "FEED_THE_KRAKEN_REQUEST", playerId: "p1", targetPlayerId: "p2" }) // → p2 is asked
 * actor.send({ type: "FEED_THE_KRAKEN_RESPONSE", playerId: "p3", confirmed: true }) // → still waiting for p2
 * actor.send({ type: "FEED_THE_KRAKEN_RESPONSE", playerId: "p2", confirmed: true }) // → p2 eliminated, 1 of 2 feeds used
 * actor.send({ type: "FEED_THE_KRAKEN_REQUEST", playerId: "p1", targetPlayerId: "p2" }) // → nothing: p2 is out
 * actor.send({ type: "FLOGGING_REQUEST", playerId: "p2", targetPlayerId: "p4" }) // → nothing: p2 is out
 * ```
 *
 * Why does a bad target matter so much? While a request waits, nothing else
 * in the game moves until the target answers or the host calls it off. A request to someone who is not at the
 * table can never be answered.
 *
 * For every removal request, the asked player is asked only when the voyage
 * is not over, the asker is a player still in the game, the target is
 * another player still in the game, the target of Off with the Tongue still
 * has a tongue, and the action has not used up its limit; any other request
 * changes nothing. The target
 * picker offers only other players still in the game
 * (app/components/PlayerSelectionList.tsx:86, :94) and, for Off with the
 * Tongue, only players with a tongue (OffWithTongueView.tsx:66); an
 * eliminated player "cannot perform actions" (GameView.tsx:116); "The captain
 * cannot feed themselves to the Kraken".
 *
 * For every open request, only the asked player's answer, the asker's
 * cancel, the host's cancel, a player leaving the table or the end of the
 * voyage closes it: yes
 * carries the action out; no, a cancel or a leave leaves everything else as
 * it was and uses nothing up
 * (party/machine/prompts.ts "Only the player a prompt asked may answer it";
 * the tests that deny each action; Decision by Tuomas Ukkola, GitHub
 * tuk-solita, 2026-12-18: the host can call off a waiting request, so a
 * player who never answers cannot stop the game, and the asker can cancel
 * their own wait; Decision by Tuomas Ukkola, GitHub tuk-solita, 2026-12-20:
 * a leave always counts and cancels whatever was waiting). The host is seat 0, or after they leave the next seat at
 * the table.
 *
 * For every yes, Feed the Kraken eliminates the target, and its result names
 * the target and says the Cult won exactly when the target is the Cult
 * Leader, and then the voyage is over: no request opens and nothing else in
 * the game changes until the host goes Back to Lobby (Decision by Tuomas
 * Ukkola, GitHub tuk-solita, 2026-12-18: feeding the Cult Leader ends the
 * voyage, as "the Cult immediately wins the game"); Off with the Tongue
 * silences the target; flogging shows a card that is one of the two roles
 * the target does not hold (a Cult Leader counts as a Cultist) and makes the
 * target unconvertible. Every seat's view shows the same outcome (the result
 * screens; the dashboard's "not X" list).
 *
 * For every game, the Kraken is fed at most twice, and Off with the Tongue
 * and flogging work once each; Back to Lobby gives them all back ("The
 * Kraken can only be fed 2 times per game."; the "already used" texts;
 * gameMachine.test.ts usage limits).
 *
 * The model keeps who is at the table, who is out, who is silenced, each
 * flogging card's allowed pair, the open request and the uses. It reads only
 * the history: six seats on a manual deal with the Cult Leader on any seat,
 * requests from any seat to any seat or to a seat nobody holds, answers from
 * the asked player or anyone else, cancels from the asker, the host or
 * anyone else,
 * Denial of Command, players leaving, and Back to Lobby. Math.random follows
 * draws in the history, so the flogging card varies; it is checked as an
 * allowed pair, never as one answer.
 *
 * Limits: Back to Lobby is tried only
 * while all six players are at the table. No conversion happens, so no seat
 * is a converted Cultist. GameServer's sockets are not driven.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import type { Role } from "../machine/types";
import { viewFor } from "../visibility";
import { calibration, decision, histories, id, voyage } from "./voyage";

const SEATS = 6;
const GHOST = 6;
// Six seats deal three Sailors, two Pirates and the Cult Leader.
const deck: Role[] = [
  "CULT_LEADER",
  "PIRATE",
  "PIRATE",
  "SAILOR",
  "SAILOR",
  "SAILOR",
];

const actions = ["feed", "tongue", "flog"] as const;
type Action = (typeof actions)[number];
const REQUEST = {
  feed: "FEED_THE_KRAKEN_REQUEST",
  tongue: "OFF_WITH_TONGUE_REQUEST",
  flog: "FLOGGING_REQUEST",
} as const;
const RESPONSE = {
  feed: "FEED_THE_KRAKEN_RESPONSE",
  tongue: "OFF_WITH_TONGUE_RESPONSE",
  flog: "FLOGGING_CONFIRMATION_RESPONSE",
} as const;
const WAITING = {
  feed: "feedTheKraken",
  tongue: "offWithTongueAction",
  flog: "floggingAction",
} as const;

type Step =
  | { kind: "request"; action: Action; by: number; target: number }
  // `by: -1` answers as whoever the last request asked.
  | { kind: "answer"; action: Action; by: number; yes: boolean }
  | { kind: "deny"; by: number }
  | { kind: "leave"; by: number }
  | { kind: "cancel"; by: number }
  | { kind: "lobby" };
type History = { leader: number; steps: Step[]; draws: number[] };

// A seat that nobody holds is p9.
const seat = (n: number) => (n === GHOST ? "p9" : id(n));
const role = (h: History, p: string) => {
  const roles = [...deck];
  [roles[0], roles[h.leader]] = [roles[h.leader], roles[0]];
  return roles[Number(p.slice(1))];
};
// The two roles a flogging card may show.
const allowed = (r: Role) => {
  const held = r === "CULT_LEADER" || r === "CULTIST" ? "CULTIST" : r;
  return (["SAILOR", "PIRATE", "CULTIST"] as const).filter((x) => x !== held);
};

type Resolved =
  | { kind: "request"; action: Action; by: string; target: string }
  | { kind: "answer"; action: Action; by: string; yes: boolean }
  | { kind: "deny" | "leave" | "cancel"; by: string }
  | { kind: "lobby" };
function plan(h: History): Resolved[] {
  let asked = id(0);
  return h.steps.map((s) => {
    if (s.kind === "request") {
      asked = seat(s.target);
      return { ...s, by: id(s.by), target: seat(s.target) };
    }
    if (s.kind === "answer")
      return { ...s, by: s.by === -1 ? asked : id(s.by) };
    if (s.kind === "lobby") return s;
    return { kind: s.kind, by: id(s.by) };
  });
}

const seat0 = fc.integer({ min: 0, max: SEATS - 1 });
const action = fc.constantFrom(...actions);
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("request" as const),
      action,
      by: seat0,
      target: fc.integer({ min: 0, max: GHOST }),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("answer" as const),
      action,
      by: fc.oneof(
        { weight: 3, arbitrary: fc.constant(-1) },
        { weight: 1, arbitrary: seat0 },
      ),
      yes: fc.boolean(),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant("deny" as const), by: seat0 }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant("leave" as const), by: seat0 }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("cancel" as const),
      by: fc.oneof(
        { weight: 2, arbitrary: fc.constant(0) },
        { weight: 1, arbitrary: seat0 },
      ),
    }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("lobby" as const) }) },
);
const arbitrary: fc.Arbitrary<History> = fc.record({
  leader: seat0,
  steps: fc.array(step, { maxLength: 12, size: "max" }),
  draws: fc.array(fc.integer({ min: 0, max: 99 }), {
    minLength: 1,
    maxLength: 4,
  }),
});

// A value the check accepts as any one of its options.
type AnyOf = { anyOf: readonly unknown[] };
const anyOf = (options: readonly unknown[]): AnyOf => ({ anyOf: options });
// Line an observation up with its expectation: where any option is allowed,
// an allowed observation counts as the expectation itself.
function fit(seen: unknown, want: unknown): unknown {
  if (want && typeof want === "object" && "anyOf" in want)
    return (want as AnyOf).anyOf.includes(seen) ? want : seen;
  if (Array.isArray(want) && Array.isArray(seen))
    return seen.map((s, i) => fit(s, want[i]));
  return seen;
}

type Expected = {
  ask: unknown[];
  answer: unknown[];
  effect: unknown[];
  limit: unknown[];
  reached: string[];
};

// The model: who is at the table and out, who is silenced, the flogging
// cards, the open request and the uses, advanced by the history alone.
function predict(h: History): Expected {
  const e: Expected = {
    ask: [],
    answer: [],
    effect: [],
    limit: [],
    reached: [],
  };
  const roster = [...Array(SEATS).keys()].map(id);
  let present = new Set(roster);
  let out = new Set<string>();
  let mute = new Set<string>();
  let cards = new Map<string, readonly Role[]>();
  let feeds = 0;
  let used = { tongue: false, flog: false };
  let open: { action: Action; by: string; target: string } | null = null;
  // Feeding the Cult Leader ends the voyage until Back to Lobby.
  let over = false;
  const reach = (tag: string) => e.reached.push(tag);
  // What phones show: the waiting screen, and each action's open request.
  const waiting = () => [
    over ? "over" : open ? WAITING[open.action] : "idle",
    ...actions.map((a) => (open?.action === a ? [open.by, open.target] : null)),
  ];
  const views = () => {
    const list = roster
      .filter((p) => present.has(p))
      .map((p) => [
        p,
        out.has(p),
        !mute.has(p),
        cards.has(p) ? anyOf(cards.get(p) ?? []) : null,
        cards.has(p),
      ]);
    return [...roster, "spectator"].map(() => list);
  };
  const free = (a: Action) => (a === "feed" ? feeds < 2 : !used[a]);

  for (const s of plan(h)) {
    if (s.kind === "request") {
      const { action: a, by, target } = s;
      if (target === by) reach("selfTarget");
      if (target === "p9") reach("ghostTarget");
      if (out.has(target)) reach("eliminatedTarget");
      if (!present.has(target) && target !== "p9") reach("leftTarget");
      if (out.has(by)) reach("eliminatedAsker");
      if (!present.has(by)) reach("leftAsker");
      if (!free(a)) reach("overLimit");
      if (a !== "tongue" && mute.has(target) && !out.has(target))
        reach("silencedTarget");
      if (
        !over &&
        !open &&
        present.has(by) &&
        !out.has(by) &&
        present.has(target) &&
        !out.has(target) &&
        target !== by &&
        (a !== "tongue" || !mute.has(target)) &&
        free(a)
      )
        open = { action: a, by, target };
      e.ask.push(waiting());
    } else {
      let result: unknown[] | undefined;
      if (s.kind === "answer") {
        if (open && open.action === s.action && open.target !== s.by)
          reach(s.yes ? "wrongAnswerer" : `${s.action}WrongDecliner`);
        if (open && open.action === s.action && open.target === s.by) {
          const { target } = open;
          open = null;
          if (!s.yes) {
            reach("declined");
            result = [s.action, null];
          } else if (s.action === "feed") {
            reach("feed");
            out.add(target);
            feeds++;
            if (feeds === 2) reach("feedTwice");
            const won = role(h, target) === "CULT_LEADER";
            result = ["feed", [target, won]];
            if (won) {
              reach("cultWin");
              over = true;
            }
          } else if (s.action === "tongue") {
            reach("tongue");
            mute.add(target);
            used.tongue = true;
            result = ["tongue", "done"];
          } else {
            reach("flog");
            if (role(h, target) === "CULT_LEADER") reach("flogLeader");
            const options = allowed(role(h, target));
            cards.set(target, options);
            used.flog = true;
            result = ["flog", anyOf(options)];
          }
        }
      } else if (s.kind === "cancel") {
        // The host is whoever sits first at the table; the asker can cancel
        // their own request.
        const host = roster.find((p) => present.has(p));
        if (open && (s.by === host || s.by === open.by)) {
          reach(s.by === host ? "cancel" : "askerCancel");
          result = [open.action, null];
          open = null;
        } else if (open) reach("guestCancel");
      } else if (open && s.kind === "leave" && present.has(s.by)) {
        // A leave closes the request, whoever leaves, and uses nothing up.
        reach("leaveCloses");
        result = [open.action, null];
        open = null;
        present.delete(s.by);
      } else if (open && s.kind !== "lobby") {
        reach("whileOpen");
      } else if (s.kind === "deny") {
        if (present.has(s.by) && !over) out.add(s.by);
      } else if (s.kind === "leave") {
        present.delete(s.by);
      } else if (present.size === SEATS) {
        if (feeds || used.tongue || used.flog) reach("lobbyRestores");
        // It ends the voyage, and the open request with it.
        if (open) reach("lobbyCloses");
        open = null;
        over = false;
        present = new Set(roster);
        out = new Set();
        mute = new Set();
        cards = new Map();
        feeds = 0;
        used = { tongue: false, flog: false };
      }
      e.answer.push(waiting());
      if (result) e.effect.push(result);
    }
    e.effect.push(views());
    e.limit.push([feeds, used.tongue, used.flog]);
  }
  return e;
}

type Actor = Parameters<Parameters<typeof voyage>[3]>[0];
function play(
  h: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  voyage(SEATS, true, observe, (actor: Actor) => {
    const deal = () =>
      [...Array(SEATS).keys()].forEach((i) => {
        actor.send({
          type: "SELECT_ROLE",
          playerId: id(i),
          role: role(h, id(i)),
        });
        actor.send({ type: "CONFIRM_ROLE", playerId: id(i) });
      });
    deal();
    let draw = 0;
    vi.mocked(Math.random).mockImplementation(
      () => h.draws[draw++ % h.draws.length] / 100,
    );
    const status = (a: Action) => {
      const c = actor.getSnapshot().context;
      return a === "feed"
        ? c.feedTheKrakenStatus
        : a === "tongue"
          ? c.offWithTongueStatus
          : c.floggingStatus;
    };
    const waiting = () => {
      const snap = actor.getSnapshot();
      const a = actions.find((x) => snap.matches({ playing: WAITING[x] }));
      return [
        a
          ? WAITING[a]
          : snap.matches({ playing: "over" })
            ? "over"
            : snap.matches({ playing: "idle" })
              ? "idle"
              : JSON.stringify(snap.value),
        // A phone shows a request while its state is PENDING.
        ...actions.map((x) => {
          const s = status(x);
          return s?.state === "PENDING"
            ? [s.initiatorId, s.targetPlayerId]
            : null;
        }),
      ];
    };
    // What each seat's phone shows of every player still listed.
    const views = () => {
      const snap = actor.getSnapshot();
      return [...[...Array(SEATS).keys()].map(id), undefined].map((s) => {
        const view = JSON.parse(JSON.stringify(viewFor(s, snap)));
        return view.context.players.map(
          (p: {
            id: string;
            isEliminated: boolean;
            hasTongue: boolean;
            notRole: Role | null;
            isUnconvertible: boolean;
          }) => [
            p.id,
            p.isEliminated,
            p.hasTongue,
            p.notRole,
            p.isUnconvertible,
          ],
        );
      });
    };
    for (const s of plan(h)) {
      if (s.kind === "request") {
        actor.send({
          type: REQUEST[s.action],
          playerId: s.by,
          targetPlayerId: s.target,
        });
        observe("ask", waiting());
      } else {
        if (s.kind === "answer") {
          const before = status(s.action);
          actor.send({
            type: RESPONSE[s.action],
            playerId: s.by,
            confirmed: s.yes,
          } as never);
          const after = status(s.action);
          // An answer that settled a request: what its result screen shows.
          if (after !== before) {
            const c = actor.getSnapshot().context;
            const fed = c.feedTheKrakenStatus?.result;
            observe("effect", [
              s.action,
              after?.state !== "COMPLETED"
                ? null
                : s.action === "feed"
                  ? [fed?.targetPlayerId, fed?.cultVictory]
                  : s.action === "flog"
                    ? c.floggingStatus?.result?.notRole
                    : "done",
            ]);
          }
        } else if (s.kind === "cancel" || s.kind === "leave") {
          const before = actions.map(status);
          actor.send({
            type:
              s.kind === "cancel" ? "CANCEL_REMOVAL_REQUEST" : "LEAVE_LOBBY",
            playerId: s.by,
          });
          // A cancel or leave that settled a request: it shows no result.
          actions.forEach((a, i) => {
            const after = status(a);
            if (after !== before[i])
              observe("effect", [
                a,
                after?.state === "COMPLETED" ? "completed" : null,
              ]);
          });
        } else if (s.kind === "deny") {
          actor.send({ type: "DENIAL_OF_COMMAND", playerId: s.by });
        } else if (actor.getSnapshot().context.players.length === SEATS) {
          actor.send({ type: "BACK_TO_LOBBY", playerId: id(0) });
          if (actor.getSnapshot().matches("lobby")) {
            actor.send({ type: "START_GAME", playerId: id(0) });
            deal();
          }
        }
        observe("answer", waiting());
      }
      observe("effect", views());
      const c = actor.getSnapshot().context;
      observe("limit", [
        c.feedTheKrakenCount,
        c.isOffWithTongueUsed,
        c.isFloggingUsed,
      ]);
    }
  });
}

const ask = (action: Action, by: number, target: number): Step => ({
  kind: "request",
  action,
  by,
  target,
});
const yes = (action: Action, by = -1): Step => ({
  kind: "answer",
  action,
  by,
  yes: true,
});
const no = (action: Action, by = -1): Step => ({
  kind: "answer",
  action,
  by,
  yes: false,
});
const base = (steps: Step[]): History => ({ leader: 5, steps, draws: [0, 60] });
const cases: Record<string, History> = {
  feed: base([ask("feed", 1, 2), yes("feed")]),
  tongue: base([ask("tongue", 1, 2), yes("tongue")]),
  flog: base([ask("flog", 1, 2), yes("flog")]),
  // The second card of a flogged Cult Leader's pair: never "not a Cultist".
  flogLeader: { ...base([ask("flog", 1, 5), yes("flog")]), draws: [60] },
  declined: base([
    ask("feed", 1, 2),
    no("feed"),
    ask("tongue", 1, 2),
    no("tongue"),
    ask("flog", 1, 2),
    no("flog"),
  ]),
  selfTarget: base([ask("feed", 1, 1), yes("feed")]),
  eliminatedTarget: base([
    { kind: "deny", by: 2 },
    ask("tongue", 1, 2),
    yes("tongue"),
  ]),
  // p2 leaves while p1's target list still shows them.
  leftTarget: base([
    { kind: "leave", by: 2 },
    ask("feed", 1, 2),
    ask("tongue", 3, 4),
    yes("tongue"),
  ]),
  ghostTarget: base([ask("flog", 1, GHOST), ask("flog", 3, 4), yes("flog")]),
  eliminatedAsker: base([
    { kind: "deny", by: 1 },
    ask("flog", 1, 2),
    yes("flog", 2),
  ]),
  leftAsker: base([
    { kind: "leave", by: 1 },
    ask("feed", 1, 2),
    yes("feed", 2),
  ]),
  wrongAnswerer: base([
    ask("feed", 1, 2),
    yes("feed", 3),
    yes("feed", 1),
    yes("tongue", 2),
    yes("feed", 2),
  ]),
  feedWrongDecliner: base([
    ask("feed", 1, 2),
    no("feed", 3),
    no("feed", 1),
    yes("feed", 2),
  ]),
  tongueWrongDecliner: base([
    ask("tongue", 1, 2),
    no("tongue", 3),
    no("tongue", 1),
    yes("tongue", 2),
  ]),
  flogWrongDecliner: base([
    ask("flog", 1, 2),
    no("flog", 3),
    no("flog", 1),
    yes("flog", 2),
  ]),
  feedTwice: base([
    ask("feed", 1, 2),
    yes("feed"),
    ask("feed", 1, 3),
    yes("feed"),
  ]),
  overLimit: base([
    ask("feed", 1, 2),
    yes("feed"),
    ask("feed", 1, 3),
    yes("feed"),
    ask("feed", 1, 4),
    yes("feed"),
    ask("tongue", 1, 4),
    yes("tongue"),
    ask("tongue", 1, 0),
    yes("tongue"),
  ]),
  lobbyRestores: base([
    ask("feed", 1, 2),
    yes("feed"),
    ask("feed", 1, 3),
    yes("feed"),
    ask("flog", 1, 4),
    yes("flog"),
    { kind: "lobby" },
    ask("feed", 1, 2),
    yes("feed"),
    ask("flog", 1, 2),
    yes("flog"),
  ]),
  lobbyCloses: base([
    ask("feed", 1, 2),
    { kind: "lobby" },
    yes("feed", 2),
    ask("flog", 1, 2),
    yes("flog"),
  ]),
  // Whoever leaves while a request waits closes it, and nothing is used up:
  // the Kraken is still fed twice after.
  leaveCloses: base([
    ask("feed", 1, 2),
    { kind: "leave", by: 3 },
    yes("feed"),
    ask("feed", 1, 2),
    { kind: "leave", by: 2 },
    ask("feed", 1, 4),
    yes("feed"),
    ask("feed", 0, 5),
    yes("feed"),
  ]),
  whileOpen: base([
    ask("feed", 1, 2),
    { kind: "deny", by: 3 },
    { kind: "leave", by: 4 },
    { kind: "lobby" },
    ask("tongue", 3, 4),
    yes("feed"),
  ]),
  // The host calls off each kind of request; when the host leaves, the next
  // seat hosts. Nothing is used up: the Kraken is still fed twice after.
  cancel: base([
    ask("feed", 1, 2),
    { kind: "cancel", by: 0 },
    yes("feed"),
    ask("flog", 1, 2),
    { kind: "cancel", by: 0 },
    ask("tongue", 1, 2),
    { kind: "leave", by: 0 },
    { kind: "cancel", by: 1 },
    ask("feed", 1, 2),
    yes("feed"),
    ask("feed", 1, 3),
    yes("feed"),
  ]),
  // A silenced player can still be flogged and fed.
  silencedTarget: base([
    ask("tongue", 1, 2),
    yes("tongue"),
    ask("flog", 1, 2),
    yes("flog"),
    ask("feed", 1, 2),
    yes("feed"),
  ]),
  // The asker withdraws each kind of request; nothing is used up.
  askerCancel: base([
    ask("feed", 1, 2),
    { kind: "cancel", by: 1 },
    ask("flog", 3, 2),
    { kind: "cancel", by: 3 },
    ask("tongue", 4, 5),
    { kind: "cancel", by: 4 },
    ask("tongue", 4, 5),
    yes("tongue"),
  ]),
  // Nobody but the asker and the host can call a request off, whichever
  // kind it is.
  guestCancel: base([
    ask("feed", 1, 2),
    { kind: "cancel", by: 2 },
    { kind: "cancel", by: 3 },
    yes("feed"),
    // The Kraken took p2, so the next requests ask p3 and p4.
    ask("tongue", 1, 3),
    { kind: "cancel", by: 4 },
    yes("tongue"),
    ask("flog", 1, 4),
    { kind: "cancel", by: 3 },
    yes("flog"),
  ]),
  // After the Cult wins, only leaving and Back to Lobby do anything.
  cultWin: base([
    ask("feed", 1, 5),
    yes("feed"),
    ask("tongue", 1, 2),
    yes("tongue"),
    { kind: "deny", by: 3 },
    { kind: "lobby" },
    ask("feed", 1, 2),
    yes("feed"),
  ]),
};

function reached(h: History) {
  return predict(h).reached;
}

const PROMPT_AUTHORITY =
  'party/machine/prompts.ts "Only the player a prompt asked may answer it"; party/feed_the_kraken.test.ts "should set status to CANCELLED and NOT eliminate player when they deny"; party/off_with_tongue.test.ts "should NOT silence player when they deny"; gameMachine.test.ts "should clear floggingStatus when denied".';

for (const [field, statement, authority, constructed, wrong] of [
  [
    "ask",
    "For every removal request, the target is asked only when the voyage is not over, the asker is a player still in the game, the target is another player still in the game, the target of Off with the Tongue still has a tongue, and the action has not used up its limit; any other request changes nothing.",
    `${decision.replace("2026-12-12", "2026-12-18")}feeding the Cult Leader ends the voyage; ` +
      'app/components/PlayerSelectionList.tsx:86 and :94 offer only other players still in the game; app/components/views/OffWithTongueView.tsx:66 disables players already silenced; app/components/GameView.tsx:116 "You\'ve been eliminated and cannot perform actions."; app/i18n/locales/en/common.json:298 "The captain cannot feed themselves to the Kraken."',
    "feed",
    ["idle", null, null, null],
  ],
  [
    "answer",
    "For every open removal request, only the asked player's answer, the asker's cancel, the host's cancel, a player leaving the table or the end of the voyage closes it: yes carries the action out, feeding the Cult Leader ending the voyage; no, a cancel or a leave leaves everything else as it was and uses nothing up.",
    `${decision.replace("2026-12-12", "2026-12-18")}feeding the Cult Leader ends the voyage, the host can call off a waiting request, and the asker can cancel their own; ${decision.replace("2026-12-12", "2026-12-20")}a leave always counts and cancels whatever was waiting; Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: Back to Lobby works even if a request is waiting; ` +
      PROMPT_AUTHORITY,
    "feed",
    ["feedTheKraken", ["p1", "p2"], null, null],
  ],
  [
    "effect",
    "For every yes, Feed the Kraken eliminates the target and its result names the target and says the Cult won exactly when the target is the Cult Leader, after which nothing in the game changes until Back to Lobby; Off with the Tongue silences the target; flogging shows one of the two roles the target does not hold, a Cult Leader counting as a Cultist, and makes the target unconvertible; every seat's view shows the same outcome.",
    `${decision.replace("2026-12-12", "2026-12-18")}feeding the Cult Leader ends the voyage; ` +
      'app/i18n/locales/en/common.json:160 "The Cult Leader was fed to the Kraken! The Cult Leader and all Cultists immediately win the game."; the Feed the Kraken result modal in app/[lng]/game/page.tsx; app/components/GameView.tsx:298 lists every flogged player\'s "not" role; offWithTongue.requestDesc; party/machine/gameMachine.test.ts "should execute flogging when confirmed".',
    "feed",
    "nothing",
  ],
  [
    "limit",
    "For every game, the Kraken is fed at most twice, and Off with the Tongue and flogging work once each; Back to Lobby gives them all back.",
    'app/i18n/locales/en/common.json:162 "The Kraken can only be fed 2 times per game."; flogging.alreadyUsed and offWithTongue.alreadyUsed; party/machine/gameMachine.test.ts:1135-1263 usage limits; gameMachine.ts backToLobby resets the uses.',
    "feed",
    [0, false, false],
  ],
] as const) {
  const law = `removal-${field}`;
  oracleProperty<History, Expected>({
    id: law,
    owns: [
      "party/machine/gameMachine.ts#gameMachine",
      "party/machine/gameMachine.ts#canAsk",
      "party/machine/gameMachine.ts#isAsker",
      "party/machine/gameMachine.ts#floggingNotUsed",
      "party/machine/gameMachine.ts#feedTheKrakenNotAtLimit",
      "party/machine/gameMachine.ts#offWithTongueNotUsed",
      "party/machine/gameMachine.ts#isConfirmed",
      "party/machine/gameMachine.ts#askForRemoval",
      "party/machine/gameMachine.ts#executeFlogging",
      "party/machine/gameMachine.ts#executeOffWithTongue",
      "party/machine/gameMachine.ts#cancelFeedTheKraken",
      "party/machine/gameMachine.ts#executeFeedTheKraken",
      "party/machine/gameMachine.ts#cultWon",
      "party/machine/prompts.ts#isPromptedPlayer",
      "party/machine/prompts.ts#isAsker",
      "party/machine/gameMachine.ts#isHost",
    ],
    law: {
      statement,
      authority,
      limits:
        "Six seats on a manual deal and no conversion. Back to Lobby is tried only with all six players at the table. GameServer's sockets are not driven.",
    },
    histories: histories(arbitrary, cases),
    reached: (h) => reached(h),
    model: predict,
    driver: play,
    check: (_, trace, expected) => {
      const errors = trace.filter((x) => x.checkpoint === "error");
      const seen = trace
        .filter((x) => x.checkpoint === field)
        .map((x, i) => fit(x.value, expected[field][i]));
      return (
        differs("error", law, errors, []) ??
        differs(field, law, seen, expected[field]) ??
        pass
      );
    },
    calibrations: calibration(law, constructed, field, wrong),
  });
}
