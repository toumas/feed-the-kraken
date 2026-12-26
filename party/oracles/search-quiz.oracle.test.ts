/**
 * This oracle owns the Cult Cabin Search once it has begun: the cover quiz
 * every player in the game answers, the result when time is up, the limit
 * of one search a game, and what each phone receives of the quiz. It is
 * checked on the game state and on every seat's view after each message,
 * and owns the search's quiz steps in party/machine/gameMachine.ts and
 * viewFor in party/visibility.ts.
 *
 * ```ts
 * actor.send({ type: "SUBMIT_CULT_CABIN_SEARCH_ACTION", playerId: "p2", answer }) // → p2's last answer counts
 * clock.increment(31_000) // → finished and used up; the result lists who answered their own question right
 * actor.send({ type: "START_CULT_CABIN_SEARCH", initiatorId: "p3" }) // → nothing once a search has finished, until Reset or Back to Lobby
 * viewFor("p3", snapshot).context.cabinSearchStatus // → p3's own question, answer and result; no other seat's
 * ```
 *
 * Why may a phone not see the others' answers? While the quiz runs, the
 * Cult Leader's phone shows the three officers' roles instead of a
 * question, so the Cult Leader never answers. A list of everyone's answers,
 * or of everyone who answered right, is then missing exactly one seat that
 * got a question: the Cult Leader's.
 *
 * Three parts decide each state. The table: the players still in the game
 * when the search began, each of whom gets a question. The answers: each
 * player's last answer while the quiz runs. The use: whether a search has
 * finished since the voyage began.
 *
 * For every search, each player in the game gets one question and their
 * last answer counts; an answer from an eliminated player, or outside the
 * quiz, changes nothing; when time is up the search is finished and used
 * up, and its result lists exactly the players whose last answer was the
 * right option of their own question. For every voyage, after a search has
 * finished, a new one does not start until Reset or Back to Lobby; a
 * cancelled one does not use the search up (the rulebook has one "Cult
 * cabin search" card). For every seat and every moment, that seat's view
 * of the search holds its own question, answer and result and no other
 * seat's, as for the Guns Stash. Decision by Tuomas Ukkola (GitHub
 * tuk-solita), 2026-12-20: these rules, and each phone receives only its
 * own part of the search's quiz.
 *
 * The model keeps the table, whether a search runs, whether one has
 * finished, and each answer's kind, and predicts the phase, the use, the
 * status (its state, who got a question, who answered, who was right) and
 * each seat's and a seatless connection's view of the same three lists.
 * The driver deals six seats by hand with the Cult Leader on the history's
 * seat. A start is the start and every player in the game claiming, the
 * first three officers and the rest Crew; an abort is a start called off
 * by the same player. A right answer is the quiz's right option for the
 * question that player got, a wrong one another option, junk no option.
 *
 * Limits: the claims before the quiz are the cabin oracle's, its length the
 * timers oracle's, and the officers' roles the Cult Leader sees the
 * visibility oracle's. Back to Lobby starts the next voyage at once with
 * the same deal.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { QUIZ_QUESTIONS } from "../../app/data/quiz";
import type { CabinRole, Role } from "../machine/types";
import { viewFor } from "../visibility";
import { actorFailure, histories, id, voyage } from "./voyage";

const decision =
  "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: these rules, and each phone receives only its own part of the search's quiz.";
const SEATS = 6;
const OFFICERS: CabinRole[] = ["CAPTAIN", "NAVIGATOR", "LIEUTENANT"];
const deck: Role[] = [
  "CULT_LEADER",
  "PIRATE",
  "PIRATE",
  "SAILOR",
  "SAILOR",
  "SAILOR",
];

// --- Histories --------------------------------------------------------------

type Kind =
  | "start"
  | "abort"
  | "right"
  | "wrong"
  | "junk"
  | "time"
  | "deny"
  | "reset"
  | "lobby";
type Step = { kind: Kind; by: number };
type History = { leader: number; steps: Step[] };
const seat0 = fc.integer({ min: 0, max: SEATS - 1 });
const arbitrary: fc.Arbitrary<History> = fc.record({
  leader: seat0,
  steps: fc.array(
    fc.record({
      kind: fc.oneof(
        { arbitrary: fc.constantFrom<Kind>("start", "abort"), weight: 3 },
        {
          arbitrary: fc.constantFrom<Kind>("right", "wrong", "junk"),
          weight: 6,
        },
        { arbitrary: fc.constant<Kind>("time"), weight: 2 },
        { arbitrary: fc.constant<Kind>("deny"), weight: 1 },
        { arbitrary: fc.constantFrom<Kind>("reset", "lobby"), weight: 1 },
      ),
      by: seat0,
    }),
    { maxLength: 30, size: "max" },
  ),
});
type Move = { kind: Kind; by: string };
type Plan = { leader: number; moves: Move[] };

// --- Model ------------------------------------------------------------------

type Status = {
  state: "ACTIVE" | "COMPLETED" | "CANCELLED";
  questions: string[] | null;
  answers: Record<string, Kind>;
};
type State = {
  running: boolean;
  used: boolean;
  out: string[];
  status: Status | null;
};
const begin = (): State => ({
  running: false,
  used: false,
  out: [],
  status: null,
});
const roster = Array.from({ length: SEATS }, (_, i) => id(i));
const inGame = (s: State) => roster.filter((p) => !s.out.includes(p));

// Whether a move is sent. Starts and Denial of Command come between
// actions from players in the game, and a start needs three of them to hold
// the officer roles; Denial of Command keeps three in the game; answers come
// from anyone, at any time; time passes only during the quiz; Reset and
// Back to Lobby come from the host, Back to Lobby between actions.
function legal(s: State, { kind, by }: Move) {
  switch (kind) {
    case "start":
    case "abort":
      return !s.running && !s.out.includes(by);
    case "deny":
      return !s.running && !s.out.includes(by) && inGame(s).length > 3;
    case "time":
      return s.running;
    case "reset":
      return by === id(0);
    case "lobby":
      return by === id(0) && !s.running;
    default:
      return true;
  }
}

// One message's effect, by the laws.
function step(s: State, { kind, by }: Move): State {
  switch (kind) {
    // Once a search has finished, nothing starts another.
    case "start":
      return s.used
        ? s
        : {
            ...s,
            running: true,
            status: { state: "ACTIVE", questions: inGame(s), answers: {} },
          };
    // A cancelled search uses nothing up.
    case "abort":
      return s.used
        ? s
        : {
            ...s,
            status: { state: "CANCELLED", questions: null, answers: {} },
          };
    case "time":
      return {
        ...s,
        running: false,
        used: true,
        status: { ...(s.status as Status), state: "COMPLETED" },
      };
    case "deny":
      return { ...s, out: [...s.out, by] };
    // Reset and Back to Lobby begin the voyage again.
    case "reset":
    case "lobby":
      return begin();
    default:
      // Only a player in the game, during the quiz, answers; the last
      // answer counts.
      return s.running && !s.out.includes(by)
        ? {
            ...s,
            status: {
              ...(s.status as Status),
              answers: { ...s.status?.answers, [by]: kind },
            },
          }
        : s;
  }
}

const sorted = (xs: string[]) => [...xs].sort();
// The three lists a phone could read, for `seat`, or for the table.
function lists(status: Status | null, seat?: string) {
  if (!status) return null;
  const mine = (xs: string[]) =>
    seat === "table" ? sorted(xs) : xs.filter((p) => p === seat);
  const answered = Object.keys(status.answers);
  return {
    questions: status.questions && mine(status.questions),
    answered: status.state === "CANCELLED" ? null : mine(answered),
    correct:
      status.state === "COMPLETED"
        ? mine(answered.filter((p) => status.answers[p] === "right"))
        : null,
  };
}

function record(s: State) {
  return {
    phase: s.running ? "quiz" : "idle",
    used: s.used,
    state: s.status?.state ?? null,
    ...lists(s.status, "table"),
  };
}
const views = (s: State) =>
  [...roster, undefined].map((seat) => lists(s.status, seat));

// The law that reads each message's result.
const checkpointOf = (kind: Kind) =>
  ["start", "abort", "reset", "lobby"].includes(kind) ? "once" : "quiz";

function resolve(h: History): Plan {
  const moves: Move[] = [];
  let s = begin();
  for (const x of h.steps) {
    const move = { kind: x.kind, by: id(x.by) };
    if (!legal(s, move)) continue;
    moves.push(move);
    s = step(s, move);
  }
  return { leader: h.leader, moves };
}

function model({ moves }: Plan) {
  let s = begin();
  return moves.flatMap((m): [string, unknown][] => {
    s = step(s, m);
    return [
      [checkpointOf(m.kind), record(s)],
      ["view", views(s)],
    ];
  });
}

// --- Driver -----------------------------------------------------------------

type Shown = {
  state?: string;
  playerQuestions?: Record<string, number>;
  playerAnswers?: Record<string, string>;
  result?: { correctAnswers: string[] };
};
// The same three lists, read from what production sends.
const read = (x: Shown | undefined) =>
  x && {
    questions: x.playerQuestions
      ? sorted(Object.keys(x.playerQuestions))
      : null,
    answered: x.playerAnswers ? sorted(Object.keys(x.playerAnswers)) : null,
    correct: x.result ? sorted(x.result.correctAnswers) : null,
  };

function driver(
  { leader, moves }: Plan,
  observe: (c: string, v: unknown) => void,
) {
  voyage(SEATS, true, observe, (actor, clock) => {
    const roles = [...deck];
    [roles[0], roles[leader]] = [roles[leader], roles[0]];
    const deal = () =>
      roles.forEach((role, i) => {
        actor.send({ type: "SELECT_ROLE", playerId: id(i), role });
        actor.send({ type: "CONFIRM_ROLE", playerId: id(i) });
      });
    deal();
    // The quiz's right option for the question this player got, another
    // option, or none.
    const answer = (who: string, kind: Kind) => {
      const q =
        actor.getSnapshot().context.cabinSearchStatus?.playerQuestions?.[who];
      const question = q === undefined ? undefined : QUIZ_QUESTIONS[q];
      if (kind === "junk" || !question) return "junk";
      return kind === "right"
        ? question.correctAnswer
        : (question.options.find((o) => o.id !== question.correctAnswer)
            ?.id as string);
    };
    for (const { kind, by } of moves) {
      if (kind === "start" || kind === "abort") {
        actor.send({ type: "START_CULT_CABIN_SEARCH", initiatorId: by });
        if (kind === "abort")
          actor.send({ type: "CANCEL_CULT_CABIN_SEARCH", playerId: by });
        else
          actor
            .getSnapshot()
            .context.players.filter((p) => !p.isEliminated)
            .forEach((p, i) => {
              actor.send({
                type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
                playerId: p.id,
                role: OFFICERS[i] ?? "CREW",
              });
            });
      } else if (kind === "time") clock.increment(31_000);
      else if (kind === "deny")
        actor.send({ type: "DENIAL_OF_COMMAND", playerId: by });
      else if (kind === "reset")
        actor.send({ type: "RESET_GAME", playerId: by });
      else if (kind === "lobby") {
        actor.send({ type: "BACK_TO_LOBBY", playerId: by });
        actor.send({ type: "START_GAME", playerId: by });
        deal();
      } else
        actor.send({
          type: "SUBMIT_CULT_CABIN_SEARCH_ACTION",
          playerId: by,
          answer: answer(by, kind),
        });
      const snap = actor.getSnapshot();
      const c = snap.context;
      observe(checkpointOf(kind), {
        phase: snap.matches({ playing: "idle" })
          ? "idle"
          : snap.matches({ playing: { cultCabinSearch: "active" } })
            ? "quiz"
            : JSON.stringify(snap.value),
        used: c.isCultCabinSearchUsed,
        state: c.cabinSearchStatus?.state ?? null,
        ...read(c.cabinSearchStatus),
      });
      observe(
        "view",
        [...roster, undefined].map(
          (seat) =>
            read(
              JSON.parse(JSON.stringify(viewFor(seat, snap))).context
                .cabinSearchStatus,
            ) ?? null,
        ),
      );
    }
  });
}

// --- Histories by hand ------------------------------------------------------

const s = (kind: Kind, by = 0): Step => ({ kind, by });
const game = (steps: Step[], leader = 1): History => ({ leader, steps });
const cases: Record<string, History> = {
  answered: game([
    s("start", 2),
    s("wrong", 2),
    s("right", 2),
    s("right", 3),
    s("wrong", 3),
    s("junk", 4),
    s("right", 5),
    s("time"),
  ]),
  "leader silent": game([
    s("start", 3),
    s("right", 0),
    s("right", 2),
    s("wrong", 3),
    s("right", 4),
    s("right", 5),
    s("time"),
  ]),
  eliminated: game([s("deny", 5), s("start", 2), s("right", 5), s("time")]),
  outside: game([s("right", 2), s("abort", 2), s("right", 3)]),
  "used up": game([
    s("abort", 2),
    s("start", 2),
    s("time"),
    s("start", 3),
    s("abort", 3),
  ]),
  "reset frees": game([s("start", 2), s("time"), s("reset"), s("start", 4)]),
  "lobby frees": game([s("start", 2), s("time"), s("lobby"), s("start", 4)]),
};

function reached({ moves }: Plan) {
  const out = new Set<string>();
  let state = begin();
  for (const m of moves) {
    const before = state;
    state = step(state, m);
    const answer = ["right", "wrong", "junk"].includes(m.kind);
    if (m.kind === "time" && Object.keys(before.status?.answers ?? {}).length)
      out.add("answered");
    // Everyone answered but one seat: on the old views, the Cult Leader's.
    if (
      m.kind === "time" &&
      (before.status?.questions?.length ?? 0) -
        Object.keys(before.status?.answers ?? {}).length ===
        1
    )
      out.add("leader silent");
    if (answer && before.running && before.out.includes(m.by))
      out.add("eliminated");
    if (answer && !before.running) out.add("outside");
    if ((m.kind === "start" || m.kind === "abort") && before.used)
      out.add("used up");
    if (m.kind === "reset" && before.used) out.add("reset frees");
    if (m.kind === "lobby" && before.used) out.add("lobby frees");
  }
  return [...out];
}

// --- Laws -------------------------------------------------------------------

const LIMITS =
  "Six seats dealt by hand; every player in the game claims at a start, three officers and the rest Crew. The claims are the cabin oracle's, the quiz's length the timers oracle's, the officers' roles the Cult Leader sees the visibility oracle's.";

const laws = [
  [
    "search-quiz",
    "quiz",
    "For every search, each player in the game gets one question and their last answer counts; an answer from an eliminated player, or outside the quiz, changes nothing; when time is up the search is finished and used up, and its result lists exactly the players whose last answer was the right option of their own question.",
    `${decision} party/cult_cabin_search.test.ts; the results screen marks a player right by correctAnswers (app/components/views/CultCabinSearchView.tsx).`,
    "answered",
  ],
  [
    "search-once",
    "once",
    "For every voyage, after a search has finished, a new one does not start until Reset or Back to Lobby; a cancelled one does not use the search up.",
    `${decision} The rulebook's ritual cards include one "Cult cabin search".`,
    "used up",
  ],
  [
    "search-secret",
    "view",
    "For every seat and every moment, that seat's view of the search holds its own question, answer and result and no other seat's.",
    `${decision} party/visibility.ts: a role appears in a view only when the rules let that player know it; the Guns Stash's quiz is shown the same way.`,
    "leader silent",
  ],
] as const;

for (const [law, at, statement, authority, history] of laws) {
  oracleProperty<History, [string, unknown][], Plan>({
    id: law,
    owns: [
      "party/machine/gameMachine.ts#gameMachine",
      "party/machine/gameMachine.ts#answerCabinQuiz",
      "party/machine/gameMachine.ts#finishCabinSearch",
      "party/machine/gameMachine.ts#scoreQuiz",
      "party/machine/gameMachine.ts#cabinSearchNotUsed",
      "party/visibility.ts#viewFor",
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
            x.checkpoint === at ? { ...x, value: "wrong" } : x,
          ),
      },
    ],
  });
}

oracleProperty<History, [string, unknown][], Plan>({
  id: "search-error",
  owns: [
    "party/machine/gameMachine.ts#gameMachine",
    "party/machine/gameMachine.ts#answerCabinQuiz",
    "party/machine/gameMachine.ts#finishCabinSearch",
    "party/machine/gameMachine.ts#scoreQuiz",
    "party/machine/gameMachine.ts#cabinSearchNotUsed",
    "party/visibility.ts#viewFor",
  ],
  law: {
    statement:
      "For every sequence of starts, cancels, answers, the end of time, Denial of Command, Reset and Back to Lobby, no event throws.",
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
      "search-error",
      trace.filter((x) => x.checkpoint === "error"),
      [],
    ) ?? pass,
  calibrations: actorFailure("search-error", "answered"),
});
