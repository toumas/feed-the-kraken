/**
 * This oracle owns the Cult's conversion ritual from its start to its end:
 * who may start one and when, how the table's yes and no answers start or
 * cancel it, the quiz everyone answers, the limit of three, and what each
 * phone receives of the quiz. It is checked on the game state and every
 * seat's view after every message, and owns the ritual's steps in
 * party/machine/gameMachine.ts and viewFor in party/visibility.ts.
 *
 * ```ts
 * actor.send({ type: "START_CONVERSION", initiatorId: "p1" }) // → waiting for answers, p1 counted as yes; nothing when 3 rituals finished
 * actor.send({ type: "RESPOND_CONVERSION", playerId: "p2", accept: false }) // → cancelled, everyone told "Cancelled by" p2's name
 * actor.send({ type: "RESPOND_CONVERSION", playerId: "p5", accept: true }) // → the quiz starts once every player in the game said yes
 * clock.increment(31000) // → finished, counted, and the players whose last answer was right are listed
 * viewFor("p3", snapshot).context.conversionStatus.round // → p3's own question, answer and result; no other seat's
 * ```
 *
 * Why may anyone start the ritual? On the table the Captain reveals the
 * card; in the app any player starts it, so starting it reveals nobody's
 * team, and the ritual runs even when nobody is left to convert. What ends
 * it is the table: one no cancels it, and a cancelled ritual does not use up
 * one of the three conversions, while one that converted nobody does.
 *
 * Why may a phone not see the others' answers? The Cult Leader's phone shows
 * the players to convert instead of the question it got, so the Cult Leader
 * never answers. A list of everyone's answers, or of everyone who answered
 * right, is then missing exactly one seat: the Cult Leader's.
 *
 * Three parts decide each state. The table: the players still in the game,
 * which Denial of Command shrinks between rituals. The answers: each yes or
 * no while the ritual waits, then each quiz answer. The count: the rituals
 * that ran to the end of their quiz.
 *
 * For every start by a player in the game between actions, with fewer than
 * three rituals finished, the ritual waits for answers with its starter
 * counted as yes; any other start changes nothing (the rulebook's three
 * "Conversion to Cult" cards). For every answer while it waits, a no cancels
 * it at once and tells everyone who said no, and once every player in the game
 * has said yes the quiz starts with a question for each of them
 * (party/conversion.test.ts). For every quiz, each player's last answer
 * counts; when time is up the ritual is finished, counted, and lists exactly
 * the players whose last answer was right, also when it converted nobody
 * because the Cult Leader is eliminated: a list left empty would tell every
 * player so. A cancelled ritual is not counted. For every seat and every
 * moment, that seat's view of the ritual holds its own question, answer and
 * result and no other seat's. Decision by Tuomas Ukkola (GitHub toumas),
 * 2026-12-24: each phone receives only its own part of the ritual's quiz. For
 * every sequence of these messages, no event throws. Decision by Tuomas Ukkola
 * (GitHub tuk-solita), 2026-12-20: these rules, as proposed.
 *
 * The model replays the plan from the table and the count and predicts each
 * state: the phase, the count, and the ritual's status (its state, starter,
 * answers, cancel note, who got a question, who answered and who was right,
 * and while the quiz runs, that nobody is chosen yet).
 * The driver runs the real machine on a six-seat voyage with Math.random
 * held still and a simulated clock. A right answer is the option the quiz
 * marks correct for the question that player got; a wrong one is another
 * option; junk is no option at all.
 *
 * Limits: only players in the game send messages (the eliminated oracle owns
 * the rest); answers are sent only while the ritual waits, quiz answers and
 * the end of time only during the quiz. Who is converted, the Cult Leader's
 * pick, and the quiz's length are the conversion and timers oracles'. A
 * player who leaves during a ritual is not sent.
 */
import {
  differs,
  type Observation,
  oracleProperty,
  pass,
} from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { createActor, SimulatedClock } from "xstate";
import { QUIZ_QUESTIONS } from "../../app/data/quiz";
import { gameMachine } from "../machine/gameMachine";
import type { Role } from "../machine/types";
import { viewFor } from "../visibility";
import { actorFailure, calibration, histories, id } from "./voyage";

const decision =
  "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: these rules, as proposed.";
const SEATS = 6;
const LIMIT = 3;
// Dealt by hand, so the model knows the Cult Leader's seat.
const LEADER = 2;
const DEAL: Role[] = [
  "SAILOR",
  "PIRATE",
  "CULT_LEADER",
  "SAILOR",
  "PIRATE",
  "SAILOR",
];
// Names differ from ids, so the cancel note must name the player.
const nameOf = (playerId: string) => `Captain ${playerId}`;
const join = (playerId: string) => ({
  type: "JOIN_LOBBY" as const,
  playerId,
  playerName: nameOf(playerId),
  playerPhoto: null,
});

// --- Histories --------------------------------------------------------------

const KINDS = [
  "start",
  "yes",
  "no",
  "right",
  "wrong",
  "junk",
  "time",
  "deny",
] as const;
type Kind = (typeof KINDS)[number];
const kind = fc.oneof(
  { arbitrary: fc.constant<Kind>("start"), weight: 2 },
  { arbitrary: fc.constant<Kind>("yes"), weight: 6 },
  { arbitrary: fc.constant<Kind>("no"), weight: 1 },
  { arbitrary: fc.constantFrom<Kind>("right", "wrong", "junk"), weight: 4 },
  { arbitrary: fc.constant<Kind>("time"), weight: 2 },
  { arbitrary: fc.constant<Kind>("deny"), weight: 1 },
);
const arbitrary = fc.array(
  fc.record({ who: fc.integer({ min: 0, max: SEATS - 1 }), kind }),
  { maxLength: 60 },
);
type History = { who: number; kind: Kind }[];
type Move = { who: string; kind: Kind };

// --- Model ------------------------------------------------------------------

type Phase = "idle" | "pending" | "quiz";
type Status = {
  state: "PENDING" | "ACTIVE" | "COMPLETED" | "CANCELLED";
  initiator: string;
  responses: Record<string, boolean>;
  reason: string | null;
  questions: string[] | null;
  answers: Record<string, Kind> | null;
};
type State = {
  phase: Phase;
  count: number;
  living: string[];
  status: Status | null;
};

const ordered = <T>(o: Record<string, T>) =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

const begin = (): State => ({
  phase: "idle",
  count: 0,
  living: Array.from({ length: SEATS }, (_, i) => id(i)),
  status: null,
});

// Whether a move is sent: everyone sending is in the game; yes and no only
// while the ritual waits; quiz answers and time only during the quiz; Denial
// of Command only between actions, and never by the last player in the game.
function legal(state: State, { who, kind }: Move) {
  if (!state.living.includes(who)) return false;
  switch (kind) {
    case "start":
      return true;
    case "yes":
    case "no":
      return state.phase === "pending";
    case "deny":
      return state.phase === "idle" && state.living.length > 1;
    default:
      return state.phase === "quiz";
  }
}

// One message's effect, by the laws.
function step(state: State, { who, kind }: Move): State {
  const status = state.status as Status;
  switch (kind) {
    case "start":
      // Between actions, with fewer than three finished: wait for answers.
      return state.phase === "idle" && state.count < LIMIT
        ? {
            ...state,
            phase: "pending",
            status: {
              state: "PENDING",
              initiator: who,
              responses: { [who]: true },
              reason: null,
              questions: null,
              answers: null,
            },
          }
        : state;
    case "no":
      // One no cancels at once and names who said it.
      return {
        ...state,
        phase: "idle",
        status: {
          ...status,
          state: "CANCELLED",
          responses: { ...status.responses, [who]: false },
          reason: `actions.cancelledByPlayer|name:${nameOf(who)}`,
        },
      };
    case "yes": {
      const responses = { ...status.responses, [who]: true };
      // Once every player in the game said yes, each gets a question.
      return state.living.every((p) => responses[p])
        ? {
            ...state,
            phase: "quiz",
            status: {
              ...status,
              state: "ACTIVE",
              responses,
              questions: [...state.living].sort(),
              answers: {},
            },
          }
        : { ...state, status: { ...status, responses } };
    }
    case "time":
      // The quiz ends: the ritual is finished and counted.
      return {
        ...state,
        phase: "idle",
        count: state.count + 1,
        status: { ...status, state: "COMPLETED" },
      };
    case "deny":
      return { ...state, living: state.living.filter((p) => p !== who) };
    default:
      // Each player's last quiz answer counts.
      return {
        ...state,
        status: { ...status, answers: { ...status.answers, [who]: kind } },
      };
  }
}

const VALUE = {
  idle: { playing: "idle" },
  pending: { playing: { conversion: "pending" } },
  quiz: { playing: { conversion: "active" } },
};

function record({ phase, count, status }: State) {
  const answers = status?.answers;
  return {
    value: VALUE[phase],
    count,
    status: status && {
      state: status.state,
      initiator: status.initiator,
      responses: ordered(status.responses),
      reason: status.reason,
      questions: status.questions,
      answered: answers ? Object.keys(answers).sort() : null,
      // While the quiz runs nobody is chosen yet: the phone's type says
      // leaderChoice is a player or null (app/types.ts), and no pick is sent.
      choice: status.state === "ACTIVE" ? null : "not recorded",
      // Only a finished ritual lists who was right.
      correct:
        answers && status.state === "COMPLETED"
          ? Object.keys(answers)
              .filter((p) => answers[p] === "right")
              .sort()
          : null,
    },
  };
}

// The same three lists as one phone may read them: its own entries.
const seats = [...Array.from({ length: SEATS }, (_, i) => id(i)), undefined];
function views(state: State) {
  const { questions, answered, correct } = record(state).status ?? {};
  const all = [questions, answered, correct];
  return seats.map((seat) =>
    all.map((xs) => (xs ? xs.filter((p) => p === seat) : null)),
  );
}

// The kind each message is recorded under: one law reads each.
const checkpointOf = (kind: Kind) =>
  kind === "start"
    ? "start"
    : kind === "yes" || kind === "no"
      ? "answer"
      : kind === "deny"
        ? "deny"
        : "quiz";

function resolve(history: History): Move[] {
  const moves: Move[] = [];
  let state = begin();
  for (const { who, kind } of history) {
    const move = { who: id(who), kind };
    if (!legal(state, move)) continue;
    moves.push(move);
    state = step(state, move);
  }
  return moves;
}

function model(moves: Move[]) {
  let state = begin();
  return moves.flatMap((move): [string, unknown][] => {
    state = step(state, move);
    return [
      [checkpointOf(move.kind), record(state)],
      ["view", views(state)],
    ];
  });
}

// --- Driver -----------------------------------------------------------------

function driver(moves: Move[], observe: (c: string, v: unknown) => void) {
  const clock = new SimulatedClock();
  const actor = createActor(gameMachine, { clock });
  const random = vi.spyOn(Math, "random").mockReturnValue(0.25);
  actor.subscribe({ error: (error) => observe("error", String(error)) });
  const snap = () => {
    const s = actor.getSnapshot();
    const status = s.context.conversionStatus;
    const round = status?.round;
    return {
      value: s.value,
      count: s.context.conversionCount,
      status: status && {
        state: status.state,
        initiator: status.initiatorId,
        responses: ordered(status.responses),
        reason: status.cancellationReason ?? null,
        questions: round ? Object.keys(round.playerQuestions).sort() : null,
        answered: round ? Object.keys(round.playerAnswers).sort() : null,
        choice:
          status.state !== "ACTIVE"
            ? "not recorded"
            : round && "leaderChoice" in round
              ? round.leaderChoice
              : "missing",
        correct: round?.result ? [...round.result.correctAnswers].sort() : null,
      },
    };
  };
  // What each phone receives, judged as JSON.
  const look = () =>
    seats.map((seat) => {
      const round = JSON.parse(
        JSON.stringify(viewFor(seat, actor.getSnapshot())),
      ).context.conversionStatus?.round;
      return [
        round ? Object.keys(round.playerQuestions).sort() : null,
        round ? Object.keys(round.playerAnswers).sort() : null,
        round?.result ? [...round.result.correctAnswers].sort() : null,
      ];
    });
  // The answer this player would give: the quiz's own right option for the
  // question production gave them, another option, or no option at all.
  const answerFor = (who: string, kind: Kind) => {
    const q =
      actor.getSnapshot().context.conversionStatus?.round?.playerQuestions[who];
    const question = q === undefined ? undefined : QUIZ_QUESTIONS[q];
    if (kind === "junk" || !question) return "junk";
    return kind === "right"
      ? question.correctAnswer
      : (question.options.find((o) => o.id !== question.correctAnswer)
          ?.id as string);
  };
  try {
    actor.start();
    actor.send({ ...join(id(0)), type: "CREATE_LOBBY", code: "TEST" });
    for (let i = 1; i < SEATS; i++) actor.send(join(id(i)));
    actor.send({
      type: "SET_ROLE_DISTRIBUTION_MODE",
      playerId: id(0),
      mode: "manual",
    });
    actor.send({ type: "START_GAME", playerId: id(0) });
    DEAL.forEach((role, i) => {
      actor.send({ type: "SELECT_ROLE", playerId: id(i), role });
      actor.send({ type: "CONFIRM_ROLE", playerId: id(i) });
    });
    for (const { who, kind } of moves) {
      if (kind === "start")
        actor.send({ type: "START_CONVERSION", initiatorId: who });
      else if (kind === "yes" || kind === "no")
        actor.send({
          type: "RESPOND_CONVERSION",
          playerId: who,
          accept: kind === "yes",
        });
      else if (kind === "time") clock.increment(31_000);
      else if (kind === "deny")
        actor.send({ type: "DENIAL_OF_COMMAND", playerId: who });
      else
        actor.send({
          type: "SUBMIT_CONVERSION_ACTION",
          playerId: who,
          action: "ANSWER_QUIZ",
          answer: answerFor(who, kind),
        });
      observe(checkpointOf(kind), snap());
      observe("view", look());
    }
  } catch (error) {
    observe("error", String(error));
  } finally {
    actor.stop();
    random.mockRestore();
  }
}

// --- Histories by hand ------------------------------------------------------

const all = (kind: Kind) =>
  Array.from({ length: SEATS }, (_, who) => ({ who, kind }));
const ritual = (answers: History = []): History => [
  { who: 1, kind: "start" },
  ...all("yes"),
  ...answers,
  { who: 0, kind: "time" },
];
const cases: Record<string, History> = {
  declined: [
    { who: 1, kind: "start" },
    { who: 2, kind: "yes" },
    { who: 2, kind: "no" },
  ],
  "starter declines": [
    { who: 3, kind: "start" },
    { who: 3, kind: "no" },
  ],
  busy: [
    { who: 1, kind: "start" },
    { who: 4, kind: "start" },
  ],
  finished: ritual([
    { who: 0, kind: "right" },
    { who: 2, kind: "right" },
    { who: 2, kind: "wrong" },
    { who: 3, kind: "wrong" },
    { who: 3, kind: "right" },
    { who: 4, kind: "junk" },
  ]),
  eliminated: [
    { who: 5, kind: "deny" },
    ...ritual([{ who: 1, kind: "right" }]),
  ],
  leaderless: [
    { who: LEADER, kind: "deny" },
    ...ritual([
      { who: 1, kind: "right" },
      { who: 4, kind: "wrong" },
    ]),
  ],
  "leader silent": ritual([
    { who: 0, kind: "right" },
    { who: 1, kind: "wrong" },
    { who: 3, kind: "right" },
    { who: 4, kind: "junk" },
    { who: 5, kind: "right" },
  ]),
  limit: [
    ...ritual(),
    { who: 2, kind: "start" },
    { who: 2, kind: "no" },
    ...ritual(),
    ...ritual(),
    { who: 0, kind: "start" },
  ],
};

function reached(moves: Move[], _: unknown, expected: [string, unknown][]) {
  const out = new Set<string>();
  let count = 0;
  let starter = "";
  let dead = false;
  for (const [i, move] of moves.entries()) {
    // Each move owes its state, then the views.
    const rec = expected[2 * i][1] as ReturnType<typeof record>;
    if (move.kind === "deny") dead = true;
    if (move.kind === "start") {
      if (rec.status?.state === "PENDING" && rec.status.initiator === move.who)
        starter = move.who;
      if (count >= LIMIT) out.add("limit");
      else if (rec.status?.initiator !== move.who) out.add("busy");
    }
    if (move.kind === "no")
      out.add(move.who === starter ? "starter declines" : "declined");
    if (move.kind === "time") {
      count++;
      if (dead) out.add("eliminated");
      const { questions, answered, correct } = rec.status ?? {};
      if (!questions?.includes(id(LEADER)) && correct?.length)
        out.add("leaderless");
      if (
        questions?.includes(id(LEADER)) &&
        !answered?.includes(id(LEADER)) &&
        answered?.length === questions.length - 1
      )
        out.add("leader silent");
      if ((rec.status?.correct?.length ?? 0) > 0) out.add("finished");
    }
  }
  return [...out];
}

// --- Laws -------------------------------------------------------------------

const LIMITS =
  "Six seats; only players in the game send messages; yes and no only while the ritual waits, quiz answers and the end of time only during the quiz. Who is converted, the leader's pick and the quiz's length are the conversion and timers oracles'. A player leaving during a ritual is not sent.";

const laws = [
  [
    "ritual-start",
    ["start"],
    "For every start by a player in the game between actions with fewer than three rituals finished, the ritual waits for answers with its starter counted as yes; any other start changes nothing.",
    `${decision} The rulebook has three "Conversion to Cult" cards (Rules_FtK_21-06-01, Cult Ritual Cards); party/conversion.test.ts, "should automatically ready the initiator".`,
    "limit",
  ],
  [
    "ritual-answers",
    ["answer"],
    "For every answer while a ritual waits, a no cancels it at once and tells everyone who said no, and once every player in the game has said yes the quiz starts with a question for each of them.",
    `${decision} party/conversion.test.ts: "should require all non-eliminated players including cult members to respond", "should track rejection responses", "should populate playerQuestions for eligible players when becoming ACTIVE".`,
    "declined",
  ],
  [
    "ritual-quiz",
    ["quiz"],
    "For every quiz, each player's last answer counts; when time is up the ritual is finished, counted, and lists exactly the players whose last answer was right; a cancelled ritual is not counted.",
    `${decision} The rulebook's three cards; a ritual that converts nobody still counts (party/machine/gameMachine.ts, completeConversion).`,
    "finished",
  ],
  [
    "ritual-secret",
    ["view"],
    "For every seat and every moment, that seat's view of the ritual holds its own question, answer and result and no other seat's.",
    "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: each phone receives only its own part of the ritual's quiz. app/components/views/ConversionView.tsx shows the Cult Leader no question and reads only the player's own entries.",
    "leader silent",
  ],
] as const;

for (const [law, kinds, statement, authority, at] of laws) {
  oracleProperty<History, [string, unknown][], Move[]>({
    id: law,
    owns: [
      "party/machine/gameMachine.ts#startRitual",
      "party/machine/gameMachine.ts#answerRitual",
      "party/machine/gameMachine.ts#answerQuiz",
      "party/machine/gameMachine.ts#scoreQuiz",
      "party/machine/gameMachine.ts#completeConversion",
      "party/visibility.ts#viewFor",
      "party/machine/gameMachine.ts#conversionNotAtLimit",
      "party/machine/gameMachine.ts#conversionCancelled",
      "party/machine/gameMachine.ts#conversionActive",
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
    calibrations: calibration(law, at, kinds[0], {}),
  });
}

oracleProperty<History, [string, unknown][], Move[]>({
  id: "ritual-error",
  owns: [
    "party/machine/gameMachine.ts#startRitual",
    "party/machine/gameMachine.ts#answerRitual",
    "party/machine/gameMachine.ts#answerQuiz",
    "party/machine/gameMachine.ts#scoreQuiz",
    "party/machine/gameMachine.ts#conversionNotAtLimit",
    "party/machine/gameMachine.ts#conversionCancelled",
    "party/machine/gameMachine.ts#conversionActive",
  ],
  law: {
    statement:
      "For every sequence of starts, answers, quiz answers and Denial of Command, no event throws.",
    authority: `${decision} party/conversion.test.ts`,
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
      "ritual-error",
      trace.filter((x) => x.checkpoint === "error"),
      [],
    ) ?? pass,
  calibrations: actorFailure("ritual-error", "finished"),
});
