/**
 * This oracle owns the Cult's Guns Stash: who must be ready before the Cult
 * Leader hands out three guns, which allocation counts, what the timer gives
 * out, how the cover quiz is scored, and what each seat's view of the stash
 * holds. It owns the guns stash functions in gameMachine and viewFor.
 *
 * ```ts
 * viewFor(sailor, snapshot).context.gunsStashStatus // → the sailor's own question, answer and result; no other seat's
 * actor.send({ type: "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION", playerId: sailor, distribution: { p1: 1 } }) // → saved allocation unchanged
 * actor.send({ type: "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION", playerId: leader, distribution: { p1: 5 } }) // → saved allocation unchanged
 * clock.increment(31_000) // → exactly 3 guns, the Cult Leader's kept, all to seats still in the game
 * // → no guns when the Cult Leader was eliminated or left
 * actor.send({ type: "SUBMIT_CULT_GUNS_STASH_ACTION", playerId: p, answer: rightOption }) // → p marked correct
 * actor.send({ type: "CANCEL_CULT_GUNS_STASH", playerId: "p3" }) // → during the Ready check: every phone told p3 cancelled
 * actor.send({ type: "CANCEL_CULT_GUNS_STASH", playerId: "p3" }) // → during the allocation: nothing changes
 * ```
 *
 * Why does every seat answer a quiz? So that nobody at the table can tell
 * whose phone is busy handing out guns. The Cult Leader gets a question too
 * and never answers it, so once the others have answered, a list of every
 * question and answer names the Cult Leader, and so does a shared list of
 * correct answers that never contains them.
 *
 * Three parts decide the stash: the ready list, the saved allocation, and the
 * answers. The ready list starts with whoever started the stash; the
 * allocation begins once it holds every seat still in the game. The saved
 * allocation changes only on a legal allocation from the Cult Leader. When
 * the timer ends, the saved allocation is kept and topped up to three.
 *
 * For every seat and every moment, that seat's view of the stash holds its own
 * quiz question, answer and result and no other seat's; the rest of the stash
 * is the same for every seat (party/visibility.ts: a role appears in a view
 * only when the rules let that player know it). For every stash, an allocation
 * is saved only when the Cult Leader, still in the game, sends whole counts of
 * at least zero, at most three in total, to seats still in the game; anything
 * else leaves the saved one ("Distribute 3 guns total.", and only the Cult
 * Leader's screen offers it). When the timer ends with the Cult Leader in the
 * game, exactly three guns go out, each saved gun where it was saved and the
 * rest to any seats still in the game; with the Cult Leader eliminated or gone
 * from the voyage, nobody gets a gun (cult_guns_stash.test.ts:323,
 * gameMachine's stated requirement; Decision by Tuomas Ukkola, GitHub
 * toumas, 2026-12-24: a leader who left counts as an eliminated one). The
 * result marks correct exactly the seats whose last answer is the right option
 * of their own question (the results screen's card); an eliminated player's
 * answer is never kept (Decision by Tuomas Ukkola, GitHub tuk-solita,
 * 2026-12-18: nothing an eliminated player sends changes the game). The
 * allocation starts as soon as every seat still in the game is ready, online
 * or not, and not before: an offline player holds it until they come back and
 * tap Ready (Decision by Tuomas Ukkola, GitHub tuk-solita, 2026-12-18: every
 * ready check waits for offline players), and a completed stash cannot start
 * again until Back to Lobby, while a cancelled one can
 * (cult_guns_stash.test.ts:445). Any player can cancel during the Ready check;
 * once the allocation has begun, a cancel changes nothing and the stash runs
 * to its end (Decision by Tuomas Ukkola, GitHub tuk-solita, 2026-12-18: only
 * the ready check can be cancelled; the screens offer Cancel only there). A
 * cancel from an eliminated player never changes anything (Decision by Tuomas
 * Ukkola, GitHub tuk-solita, 2026-12-18: an eliminated player is out of the
 * game). Every phone's countdown ends 30 seconds after the allocation begins,
 * and after a cancel every phone is told who cancelled (types.ts endTime, the
 * cancel dialog).
 *
 * The model reads only the plan: six seats on a manual deal with the Cult
 * Leader on any seat, up to two seats eliminated before the stash, Ready
 * taps from any seat, allocations from any seat with counts from -1 to 3,
 * a fraction, an eliminated seat and a seat that does not exist, messages
 * whose allocation is missing or is no map of seats to counts, right and
 * wrong answers, a player who drops out during the Ready check and may come
 * back, and a cancel in either phase. Math.random follows draws in
 * the history, so the questions and the top-up vary; the top-up is checked
 * as an allowed set, never as one answer. Views are judged as JSON, as a
 * client receives them.
 *
 * Limits: no player goes offline once the allocation has begun. GameServer's
 * sockets are not driven. The
 * countdown is checked at the default 30 seconds, not a configured length.
 */
import { type Observation, oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { QUIZ_QUESTIONS } from "../../app/data/quiz";
import type { GunsStashStatus, Role } from "../machine/types";
import { viewFor } from "../visibility";
import {
  calibration,
  check,
  decision,
  histories,
  id,
  join,
  voyage,
} from "./voyage";

const SEATS = 6;
const GHOST = "p9";
// Six seats deal three Sailors, two Pirates and the Cult Leader.
const deck: Role[] = [
  "CULT_LEADER",
  "PIRATE",
  "PIRATE",
  "SAILOR",
  "SAILOR",
  "SAILOR",
];
const counts = [-1, 0, 1, 2, 3, 1.5] as const;

// What a phone may send that is no allocation: not a map from seats to
// counts. The first is a message without its distribution.
const MANGLED: unknown[] = [undefined, null, 5, true, "p0", []];

type Move =
  | { kind: "allocate"; seat: number; guns: Array<[number, number]> }
  | { kind: "mangled"; seat: number; value: number }
  | { kind: "answer"; seat: number; right: boolean };
type History = {
  leader: number;
  out: number[];
  // An eliminated Cult Leader left the voyage instead.
  left: boolean;
  starter: number;
  readies: number[];
  fill: boolean;
  moves: Move[];
  cancel: { phase: 0 | 1; seat: number } | null;
  // A seat that goes offline after the Ready taps, and whether it returns.
  gone: { seat: number; returns: boolean } | null;
  lobby: boolean;
  draws: number[];
};

const seat = fc.integer({ min: 0, max: SEATS - 1 });
const arbitrary: fc.Arbitrary<History> = fc.record({
  leader: seat,
  out: fc.uniqueArray(seat, { maxLength: 2 }),
  left: fc.boolean(),
  starter: seat,
  readies: fc.array(seat, { maxLength: 8 }),
  fill: fc.boolean(),
  moves: fc.array(
    fc.oneof(
      fc.record({
        kind: fc.constant("allocate" as const),
        seat,
        // Target SEATS is a seat that does not exist.
        guns: fc.array(
          fc.tuple(
            fc.integer({ min: 0, max: SEATS }),
            fc.constantFrom(...counts),
          ),
          { maxLength: 3 },
        ),
      }),
      fc.record({
        kind: fc.constant("mangled" as const),
        seat,
        value: fc.integer({ min: 0, max: MANGLED.length - 1 }),
      }),
      fc.record({
        kind: fc.constant("answer" as const),
        seat,
        right: fc.boolean(),
      }),
    ),
    { maxLength: 8 },
  ),
  cancel: fc.option(
    fc.record({ phase: fc.constantFrom(0 as const, 1 as const), seat }),
    { nil: null },
  ),
  gone: fc.option(fc.record({ seat, returns: fc.boolean() }), { nil: null }),
  lobby: fc.boolean(),
  draws: fc.array(fc.integer({ min: 0, max: 99 }), {
    minLength: 1,
    maxLength: 8,
  }),
});

const target = (n: number) => (n === SEATS ? GHOST : id(n));
const allocation = (guns: Array<[number, number]>) =>
  Object.fromEntries(guns.map(([to, n]) => [target(to), n]));
const total = (d: Record<string, number>) =>
  Object.values(d).reduce((sum, n) => sum + n, 0);

// Reduce a history to the events the driver sends, using the plan alone.
// An eliminated seat cannot start the stash, so the next seat in the game
// starts it. A cancel from a seat still in the game comes from one that is
// online; an eliminated seat may cancel too.
function plan(h: History) {
  const leader = id(h.leader);
  const active = [...Array(SEATS).keys()]
    .filter((s) => !h.out.includes(s))
    .map(id);
  const starter =
    active.find((p) => Number(p.slice(1)) >= h.starter) ?? active[0];
  // Only a seat still in the game can go offline; a cancel comes from a
  // seat that is online.
  const gone = h.gone && active.includes(id(h.gone.seat)) ? h.gone : null;
  const online = active.filter((p) => p !== (gone && id(gone.seat)));
  const canceller = (s: number) => (online.includes(id(s)) ? id(s) : online[0]);
  return {
    leader,
    leaderOut: h.out.includes(h.leader),
    // Back to Lobby deals the six roles again, so then nobody has left.
    left: h.left && h.out.includes(h.leader) && !h.lobby,
    active,
    starter,
    gone: gone && { by: id(gone.seat), returns: gone.returns },
    online: online[0],
    cancel: h.cancel && {
      ...h.cancel,
      out: h.out.includes(h.cancel.seat),
      by: h.out.includes(h.cancel.seat)
        ? id(h.cancel.seat)
        : canceller(h.cancel.seat),
    },
  };
}

type Phase = [string | undefined, string, string[], boolean];
type Seen = [string, string[], string[], string[] | null, boolean];
type Expected = {
  phase: Phase[];
  saved: Array<Record<string, number> | undefined>;
  result: Array<{
    saved: Record<string, number>;
    leaderOut: boolean;
    active: string[];
  }>;
  correct: string[][];
  view: Seen[];
  record: unknown[];
  // Not observed: whether a seat went offline while the stash waited.
  away: boolean;
};

// The model: the ready list, the saved allocation and the last answers,
// advanced by the plan's events alone.
function predict(h: History): Expected {
  const { leader, leaderOut, active, starter, gone, online, cancel } = plan(h);
  const e: Expected = {
    phase: [],
    saved: [],
    result: [],
    correct: [],
    view: [],
    record: [],
    away: false,
  };
  const ready = new Set([starter]);
  // Each seat once, as the ready list is sent.
  const readyList = () => active.filter((p) => ready.has(p));
  const allReady = () => active.every((p) => ready.has(p));
  const answers = new Map<string, boolean>();
  // Every seat's view of an open stash: before the allocation nobody has a
  // question; during it each seat still in the game has its own.
  const views = (correct: string[] | null, open = true) => {
    for (const p of [...Array(SEATS).keys()].map(id))
      e.view.push([
        p,
        open && active.includes(p) ? [p] : [],
        open && answers.has(p) ? [p] : [],
        correct && (correct.includes(p) ? [p] : []),
        true,
      ]);
  };
  // The public record: the countdown when the allocation begins, and who
  // cancelled when a stash is cancelled.
  const mark = (entry: Phase, by = "") => {
    e.phase.push(entry);
    if (entry[0] === "WAITING_FOR_PLAYERS") views(null, false);
    if (entry[0] === "DISTRIBUTION") {
      views(null);
      e.record.push(["countdown", 30_000, true]);
    }
    if (entry[0] === "CANCELLED")
      e.record.push(["cancelled", `actions.cancelledByPlayer|name:${by}`]);
  };
  let phase = "waiting";
  const step = () =>
    mark([
      phase === "waiting" ? "WAITING_FOR_PLAYERS" : "DISTRIBUTION",
      phase,
      readyList(),
      false,
    ]);
  step();
  const tap = (p: string) => {
    ready.add(p);
    if (allReady()) phase = "distribution";
    step();
  };
  for (const s of h.readies) {
    if (phase !== "waiting") break;
    tap(id(s));
  }
  // Going offline or coming back never changes who must be ready.
  const away = gone && phase === "waiting";
  if (away) {
    e.away = true;
    step();
    if (gone.returns) step();
  }
  let saved: Record<string, number> | undefined;
  const end = (state: "COMPLETED" | "CANCELLED") => {
    mark([state, "idle", readyList(), state === "COMPLETED"], cancel?.by);
    // A completed stash cannot start again in this game; after Back to
    // Lobby, or after a cancel, it starts with only the starter ready.
    if (h.lobby || state === "CANCELLED")
      mark(["WAITING_FOR_PLAYERS", "waiting", [starter], false]);
    else mark(["COMPLETED", "idle", readyList(), true]);
  };
  if (cancel?.phase === 0 && phase === "waiting") {
    // An eliminated player's cancel, and the start after it, change nothing.
    if (cancel.out) {
      step();
      step();
      return e;
    }
    mark(["CANCELLED", "idle", readyList(), false], cancel.by);
    mark(["WAITING_FOR_PLAYERS", "waiting", [starter], false]);
    return e;
  }
  if (h.fill)
    for (const p of active)
      if (!ready.has(p) && !(away && !gone.returns && p === gone.by)) tap(p);
  if (phase !== "distribution") {
    // Without everyone ready the stash waits; the driver cancels it.
    mark(["CANCELLED", "idle", readyList(), false], online);
    mark(["WAITING_FOR_PLAYERS", "waiting", [starter], false]);
    return e;
  }
  for (const m of h.moves) {
    if (m.kind === "allocate") {
      const d = allocation(m.guns);
      // An eliminated Cult Leader's allocation changes nothing.
      const legal =
        id(m.seat) === leader &&
        !leaderOut &&
        total(d) <= 3 &&
        Object.entries(d).every(
          ([to, n]) => active.includes(to) && Number.isInteger(n) && n >= 0,
        );
      if (legal) saved = d;
      e.saved.push(saved);
    } else if (m.kind === "mangled") e.saved.push(saved);
    else if (active.includes(id(m.seat))) answers.set(id(m.seat), m.right);
    views(null);
  }
  // Once the allocation has begun, a cancel changes nothing.
  if (cancel) step();
  const correct = active.filter((p) => answers.get(p) === true).sort();
  e.result.push({ saved: saved ?? {}, leaderOut, active });
  e.correct.push(correct);
  views(correct);
  end("COMPLETED");
  return e;
}

// What a result breaks of the timer's law: the allowed set is every final
// allocation that keeps the saved guns and gives exactly three, all to
// seats still in the game, or none when the Cult Leader is out.
function broken(
  final: unknown,
  { saved, leaderOut, active }: Expected["result"][number],
) {
  const d = (final ?? {}) as Record<string, number>;
  const given = Object.entries(d).filter(([, n]) => n !== 0);
  const problems: string[] = [];
  if (given.some(([, n]) => !Number.isInteger(n) || n < 0))
    problems.push("a count that is not a whole number of zero or more");
  if (leaderOut) {
    if (given.length) problems.push("guns given with the Cult Leader out");
    return problems;
  }
  if (total(d) !== 3) problems.push(`${total(d)} guns given, not 3`);
  if (given.some(([p]) => !active.includes(p)))
    problems.push("a gun given to a seat not in the game");
  if (Object.entries(saved).some(([p, n]) => (d[p] ?? 0) < n))
    problems.push("a saved gun was moved");
  return problems;
}

const base: History = {
  leader: 2,
  out: [],
  left: false,
  starter: 0,
  readies: [],
  fill: true,
  moves: [],
  cancel: null,
  gone: null,
  lobby: false,
  draws: [0, 37, 74, 11, 48, 85],
};
const by = (seat: number, guns: Array<[number, number]>): Move => ({
  kind: "allocate",
  seat,
  guns,
});
const cases: Record<string, History> = {
  legal: {
    ...base,
    moves: [
      by(2, [
        [0, 1],
        [4, 2],
      ]),
    ],
  },
  // A count of zero is a whole number of at least zero: it is saved.
  zeroGuns: {
    ...base,
    moves: [
      by(2, [
        [0, 0],
        [4, 3],
      ]),
    ],
  },
  partial: { ...base, moves: [by(2, [[3, 1]])] },
  outsider: { ...base, moves: [by(3, [[3, 1]])] },
  overflow: {
    ...base,
    moves: [
      by(2, [
        [0, 3],
        [1, 2],
      ]),
    ],
  },
  negative: { ...base, moves: [by(2, [[0, -1]])] },
  fraction: { ...base, moves: [by(2, [[0, 1.5]])] },
  ghost: { ...base, moves: [by(2, [[SEATS, 2]])] },
  eliminatedTarget: { ...base, out: [5], moves: [by(2, [[5, 3]])] },
  leaderOut: { ...base, out: [2], moves: [by(2, [[0, 3]])] },
  leaderLeft: {
    ...base,
    out: [2],
    left: true,
    moves: [by(2, [[0, 3]])],
  },
  // Each leaves the saved allocation, and the stash still runs to its end.
  mangled: {
    ...base,
    moves: [
      by(2, [[4, 2]]),
      ...MANGLED.map((_, value): Move => ({ kind: "mangled", seat: 2, value })),
    ],
  },
  rightAnswer: {
    ...base,
    moves: [
      { kind: "answer", seat: 0, right: true },
      { kind: "answer", seat: 1, right: false },
    ],
  },
  changedAnswer: {
    ...base,
    moves: [
      { kind: "answer", seat: 4, right: false },
      { kind: "answer", seat: 4, right: true },
    ],
  },
  waiting: { ...base, readies: [1, 1], fill: false },
  eliminatedReady: { ...base, out: [3], readies: [3, 1, 2, 4, 5] },
  cancelWaiting: { ...base, readies: [1], cancel: { phase: 0, seat: 4 } },
  // An eliminated player cancels the Ready check: it goes on.
  eliminatedCancel: {
    ...base,
    out: [3],
    readies: [1],
    cancel: { phase: 0, seat: 3 },
  },
  // A cancel during the allocation: the stash still completes.
  cancelAllocation: {
    ...base,
    moves: [by(2, [[0, 3]])],
    cancel: { phase: 1, seat: 1 },
  },
  again: { ...base, moves: [by(2, [[1, 3]])] },
  lobby: { ...base, lobby: true },
  // Everyone else is ready when p5 drops out; the stash waits for p5.
  offlineReturns: {
    ...base,
    readies: [1, 2, 3, 4],
    gone: { seat: 5, returns: true },
  },
  offlineStays: {
    ...base,
    readies: [1, 2, 3, 4],
    gone: { seat: 5, returns: false },
  },
};

function reached(h: History) {
  const { leader, leaderOut, left, active, cancel } = plan(h);
  const r = new Set<string>();
  const e = predict(h);
  const started = e.phase.some(([state]) => state === "DISTRIBUTION");
  if (h.readies.some((s, i) => h.readies.indexOf(s) !== i)) r.add("waiting");
  if (!h.fill && !started) r.add("waiting");
  if (e.away)
    r.add(h.gone?.returns && started ? "offlineReturns" : "offlineStays");
  if (h.readies.some((s) => h.out.includes(s))) r.add("eliminatedReady");
  if (cancel?.phase === 0 && !started)
    r.add(cancel.out ? "eliminatedCancel" : "cancelWaiting");
  if (!started) return r;
  if (cancel) r.add("cancelAllocation");
  r.add(h.lobby ? "lobby" : "again");
  if (leaderOut) r.add(left ? "leaderLeft" : "leaderOut");
  const last = e.result[0]?.saved ?? {};
  if (!leaderOut && total(last) < 3) r.add("partial");
  const said = new Map<string, boolean>();
  for (const m of h.moves) {
    if (m.kind === "answer") {
      const p = id(m.seat);
      if (said.has(p) && said.get(p) !== m.right) r.add("changedAnswer");
      if (m.right && active.includes(p)) r.add("rightAnswer");
      said.set(p, m.right);
      continue;
    }
    if (m.kind === "mangled") {
      if (id(m.seat) === leader) r.add("mangled");
      continue;
    }
    const d = allocation(m.guns);
    if (id(m.seat) !== leader) r.add("outsider");
    else if (total(d) > 3) r.add("overflow");
    else if (Object.values(d).some((n) => n < 0)) r.add("negative");
    else if (Object.values(d).some((n) => !Number.isInteger(n)))
      r.add("fraction");
    else if (GHOST in d) r.add("ghost");
    else if (Object.keys(d).some((p) => !active.includes(p)))
      r.add("eliminatedTarget");
    else if (!leaderOut) {
      r.add("legal");
      if (Object.values(d).includes(0)) r.add("zeroGuns");
    }
  }
  return r;
}

type Actor = Parameters<Parameters<typeof voyage>[3]>[0];
// Every stash field but a seat's own quiz entries, as JSON.
function shared(status: GunsStashStatus | undefined) {
  if (!status) return "none";
  const {
    playerQuestions: _q,
    playerAnswers: _a,
    results: _r,
    ...rest
  } = status;
  return JSON.stringify(rest);
}

function play(
  h: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const { active, starter, left, gone, online, cancel } = plan(h);
  // The wall clock moves a millisecond on every read, so a countdown that
  // reads the clock twice is caught on every run, not by chance.
  let tick = 1_766_000_000_000;
  const now = vi.spyOn(Date, "now").mockImplementation(() => tick++);
  try {
    voyage(
      SEATS,
      true,
      observe,
      (actor: Actor, clock) => {
        const deal = () => {
          const roles = [...deck];
          [roles[0], roles[h.leader]] = [roles[h.leader], roles[0]];
          roles.forEach((role, i) => {
            actor.send({ type: "SELECT_ROLE", playerId: id(i), role });
            actor.send({ type: "CONFIRM_ROLE", playerId: id(i) });
          });
        };
        deal();
        let draw = 0;
        vi.mocked(Math.random).mockImplementation(
          () => h.draws[draw++ % h.draws.length] / 100,
        );
        for (const s of h.out)
          actor.send({
            type: left && s === h.leader ? "LEAVE_LOBBY" : "DENIAL_OF_COMMAND",
            playerId: id(s),
          });
        const stash = () => actor.getSnapshot().context.gunsStashStatus;
        const phase = () => {
          const snap = actor.getSnapshot();
          const name = snap.matches({ playing: { gunsStash: "waiting" } })
            ? "waiting"
            : snap.matches({ playing: { gunsStash: "distribution" } })
              ? "distribution"
              : snap.matches({ playing: "idle" })
                ? "idle"
                : JSON.stringify(snap.value);
          const status = stash();
          observe("phase", [
            status?.state,
            name,
            (status?.readyPlayers ?? [])
              .filter((p) => active.includes(p))
              .sort(),
            snap.context.isGunsStashUsed,
          ]);
          if (
            status?.state === "WAITING_FOR_PLAYERS" ||
            status?.state === "DISTRIBUTION"
          )
            views();
          // The countdown runs from when the last Ready landed.
          if (status?.state === "DISTRIBUTION")
            observe("record", [
              "countdown",
              (status.endTime ?? Number.NaN) - (status.startTime ?? Number.NaN),
              (status.startTime ?? 0) >= opened &&
                (status.startTime ?? 0) <= Date.now(),
            ]);
          if (status?.state === "CANCELLED")
            observe("record", ["cancelled", status.cancellationReason]);
        };
        // What each seat's phone receives, judged as JSON.
        const views = () => {
          const snap = actor.getSnapshot();
          const server = shared(snap.context.gunsStashStatus);
          for (let i = 0; i < SEATS; i++) {
            const view = JSON.parse(JSON.stringify(viewFor(id(i), snap)));
            const status = view.context.gunsStashStatus as
              | GunsStashStatus
              | undefined;
            observe("view", [
              id(i),
              Object.keys(status?.playerQuestions ?? {}).sort(),
              Object.keys(status?.playerAnswers ?? {}).sort(),
              status?.results
                ? [...status.results.correctAnswers].sort()
                : null,
              shared(status) === server,
            ]);
          }
        };
        let opened = 0;
        const start = () => {
          opened = Date.now();
          actor.send({ type: "START_CULT_GUNS_STASH", initiatorId: starter });
          phase();
        };
        const finish = () => {
          if (h.lobby) {
            actor.send({ type: "BACK_TO_LOBBY", playerId: id(0) });
            actor.send({ type: "START_GAME", playerId: id(0) });
            deal();
          }
          start();
        };
        const stop = (by: string) => {
          actor.send({ type: "CANCEL_CULT_GUNS_STASH", playerId: by });
          phase();
        };
        start();
        for (const s of h.readies) {
          if (
            !actor.getSnapshot().matches({ playing: { gunsStash: "waiting" } })
          )
            break;
          actor.send({
            type: "CONFIRM_CULT_GUNS_STASH_READY",
            playerId: id(s),
          });
          phase();
        }
        // The server reports a dropped connection; a return is a join.
        const away =
          gone !== null &&
          actor.getSnapshot().matches({ playing: { gunsStash: "waiting" } });
        if (away) {
          actor.send({ type: "PLAYER_DISCONNECTED", playerId: gone.by });
          phase();
          if (gone.returns) {
            actor.send(join(gone.by));
            phase();
          }
        }
        if (cancel?.phase === 0 && stash()?.state === "WAITING_FOR_PLAYERS") {
          stop(cancel.by);
          start();
          return;
        }
        if (h.fill)
          for (const p of active)
            if (
              !stash()?.readyPlayers.includes(p) &&
              !(away && !gone.returns && p === gone.by)
            ) {
              actor.send({
                type: "CONFIRM_CULT_GUNS_STASH_READY",
                playerId: p,
              });
              phase();
            }
        if (stash()?.state !== "DISTRIBUTION") {
          stop(online);
          start();
          return;
        }
        for (const m of h.moves) {
          const playerId = id(m.seat);
          if (m.kind !== "answer") {
            actor.send({
              type: "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION",
              playerId,
              distribution: (m.kind === "allocate"
                ? allocation(m.guns)
                : MANGLED[m.value]) as Record<string, number>,
            });
            observe("saved", stash()?.distribution);
          } else {
            // The seat reads its own question from its own view, as its phone does.
            const mine = viewFor(playerId, actor.getSnapshot()).context
              .gunsStashStatus?.playerQuestions?.[playerId];
            const question =
              mine === undefined ? undefined : QUIZ_QUESTIONS[mine];
            const answer = m.right
              ? (question?.correctAnswer ?? "none")
              : (question?.options.find((o) => o.id !== question.correctAnswer)
                  ?.id ?? "none");
            actor.send({
              type: "SUBMIT_CULT_GUNS_STASH_ACTION",
              playerId,
              answer,
            });
          }
          views();
        }
        if (cancel) stop(cancel.by);
        clock.increment(31_000);
        const done = stash();
        observe("result", done?.distribution);
        observe("correct", [...(done?.results?.correctAnswers ?? [])].sort());
        views();
        phase();
        finish();
      },
      0,
      false,
      id,
    );
  } finally {
    now.mockRestore();
  }
}

for (const [field, statement, authority, constructed, wrong] of [
  [
    "view",
    "For every seat and every moment of a guns stash, that seat's view of the stash holds its own quiz question, answer and result and no other seat's; the rest of the stash is the same for every seat.",
    "party/visibility.ts viewFor: a role appears in a view only when the rules let that player know it; the quiz and results screens read only the player's own entries (app/components/views/CultGunsStashView.tsx:169, :338).",
    "rightAnswer",
    ["p0", ["p0", "p2"], [], null, true],
  ],
  [
    "saved",
    "For every guns stash, an allocation is saved only when the Cult Leader, still in the game, sends whole counts of zero or more, at most 3 in total, to seats still in the game; any other allocation leaves the saved one as it was.",
    "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: an eliminated player is out of the game, and nothing they send changes it. " +
      'app/i18n/locales/en/common.json:256 "Distribute 3 guns total."; only the Cult Leader\'s screen offers the allocation, over seats still in the game (app/components/views/CultGunsStashView.tsx:218).',
    "legal",
    { p0: 5 },
  ],
  [
    "result",
    "For every guns stash whose timer ends with the Cult Leader in the game, exactly 3 guns are given, every saved gun where it was saved and the rest to seats still in the game; with the Cult Leader eliminated or gone from the voyage, nobody gets a gun.",
    "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: a Cult Leader who left the voyage counts as an eliminated one. " +
      'party/cult_guns_stash.test.ts:323 "should have exactly 3 guns distributed after completion"; gameMachine.ts completeGunsStash: "Requirement: If Cult Leader is eliminated, no guns are distributed."',
    "partial",
    { p3: 5 },
  ],
  [
    "correct",
    "For every guns stash, the result marks correct exactly the seats whose last answer is the right option of the question they were given; an eliminated player's answer is never kept.",
    "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: an eliminated player is out of the game, and nothing they send changes it. app/components/views/CultGunsStashView.tsx:404 shows Correct or Wrong from results.correctAnswers; CultGunsStashView.test.tsx:243.",
    "rightAnswer",
    [],
  ],
  [
    "phase",
    "For every voyage, a guns stash moves to the allocation as soon as every seat still in the game is ready, online or not, and not before; completing it uses it up until Back to Lobby; a cancel during the Ready check from a player still in the game ends it and leaves it unused, and any other cancel changes nothing.",
    `Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: an eliminated player is out of the game and cannot cancel. Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: any player can cancel during the ready check, and nobody once the action has begun. gameMachine.ts gunsStashAllReady "All non-eliminated players must be ready"; party/cult_guns_stash.test.ts:445-482 One-Time Use Restriction; ${decision.replace("2026-12-12", "2026-12-18")}every ready check waits for offline players.`,
    "waiting",
    ["DISTRIBUTION", "distribution", [], false],
  ],
  [
    "record",
    "For every guns stash, every phone's countdown ends 30 seconds after the allocation begins, and after a cancel during the Ready check every phone is told who cancelled, by name.",
    `${decision.replace("2026-12-12", "2026-12-18")}the stash's public record is its countdown and who cancelled; party/machine/types.ts GunsStashStatus.endTime "startTime + 30000 for client-side timer sync"; party/cult_guns_stash.test.ts "should allow cancellation"; the cancel dialog in app/[lng]/game/page.tsx.`,
    "cancelWaiting",
    ["cancelled", "actions.cancelledByPlayer|name:p9"],
  ],
] as const) {
  const law = `guns-${field}`;
  oracleProperty<History, Expected>({
    id: law,
    owns: [
      "party/machine/gameMachine.ts#gameMachine",
      "party/machine/gameMachine.ts#gunsStashAllReady",
      "party/machine/gameMachine.ts#gunsStashNotUsed",
      "party/machine/gameMachine.ts#startGunsStash",
      "party/machine/gameMachine.ts#confirmGunsStashReady",
      "party/machine/gameMachine.ts#startGunsDistribution",
      "party/machine/gameMachine.ts#submitGunsDistribution",
      "party/machine/gameMachine.ts#submitGunsStashAnswer",
      "party/machine/gameMachine.ts#completeGunsStash",
      "party/machine/gameMachine.ts#cancelGunsStash",
      "party/machine/gameMachine.ts#isInGame",
      "party/visibility.ts#viewFor",
    ],
    law: {
      statement,
      authority,
      limits:
        "Six seats on a manual deal, at most two eliminated before the stash, the Cult Leader perhaps leaving instead when no Back to Lobby follows, at most one seat going offline during the Ready check and none once the allocation has begun. GameServer's sockets are not driven.",
    },
    histories: histories(arbitrary, cases),
    reached: (h) => reached(h),
    model: predict,
    driver: play,
    check: (_, trace, expected) => {
      if (field !== "result") return check(law, trace, field, expected[field]);
      const results = trace.filter((x) => x.checkpoint === "result");
      return check(
        law,
        results
          .map(
            (x, i): Observation => ({
              checkpoint: "result",
              value: broken(x.value, expected.result[i]),
            }),
          )
          .concat(trace.filter((x) => x.checkpoint === "error")),
        "result",
        expected.result.map(() => []),
      );
    },
    calibrations: calibration(law, constructed, field, wrong),
  });
}
