/**
 * This oracle owns when a quiz ends: the Conversion's, the Cult Cabin
 * Search's and the Guns Stash's, each one timed by the server. It is checked
 * on the state and the countdown a newly connecting phone is shown, while
 * the real GameServer runs on a fake clock, and it owns the quiz length
 * setting and GameServer.onStart, which restores a saved game.
 *
 * ```ts
 * clock.advance(29_999) // → the quiz still runs
 * clock.advance(30_100) // → the ritual is over: idle, its status COMPLETED
 * restart(); clock.advance(30_100) // → over too: a restart neither stops nor stretches the quiz
 * send({ type: "RESET_GAME" }) // → the quiz is gone at once, and its timer changes nothing later
 * env.QUIZ_DURATION_MS = "1500" // → the countdown runs 1.5 seconds; "0", "abc" or none keep 30
 * ```
 *
 * Why must a restart not stop the clock? Cloudflare may restart the game's
 * server at any moment, and the restored server rebuilds the game from its
 * saved state. A quiz runs on a timer, not on a message, so a restored
 * quiz whose timer was lost would wait for an end that never comes, and
 * nothing in the voyage could happen again.
 *
 * Three parts decide the answer. The countdown: the end time the phones
 * are shown, read once when the quiz starts. The buffer: up to 100 ms after
 * the countdown for answers still in flight. The outage: the time a
 * restarted server was gone, which counts like any other time.
 *
 * For every quiz, the ritual ends when its countdown ends: it still runs
 * before the end the phones are shown, and it has ended 100 ms after it,
 * whether the server restarted during the quiz or was down past its end
 * (party/machine/gameMachine.ts: "Timer starts when entering active state
 * (30 seconds + buffer)"). For every quiz, the countdown runs from the
 * moment the quiz starts for exactly the quiz length, QUIZ_DURATION_MS when
 * it is a positive number of milliseconds and 30 seconds otherwise, and a
 * restart never moves it (party/machine/constants.ts, setQuizDuration:
 * "Anything but a positive number is ignored"). For every voyage the host
 * resets during a quiz, the quiz is gone at once and its timer changes
 * nothing afterwards. Decision by Tuomas Ukkola (GitHub tuk-solita),
 * 2026-12-19: a quiz ends on its countdown, across restarts.
 *
 * The model reads the setting and the steps: it counts the time since the
 * quiz started, outages included, and predicts at each step whether the
 * quiz runs, has ended, or was reset; inside the buffer either of the first
 * two is allowed. Histories pick a ritual and a setting, start the quiz
 * with five seats, then wait, restart after an outage of up to 40 seconds,
 * or reset. A restart stops the old server and its timers, as Cloudflare's
 * eviction does, and boots a new one on the same storage. After every step
 * the driver connects a phone and records the ritual's phase and its
 * countdown, relative to the moment the quiz started, with the length the
 * Conversion's phone counts down from (ConversionView reads its duration).
 *
 * Limits: nobody answers, picks or allocates during the quiz; those results
 * belong to each ritual's own oracle. Roles are dealt from a fixed random
 * sequence. Restarts come only once the quiz runs.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { GameServer } from "../index";
import { QUIZ_DURATION_MS, setQuizDuration } from "../machine/constants";

type Socket = { id: string; send: (message: string) => void };
const sockets = new Map<string, Socket>();
vi.mock("partyserver", () => ({
  Server: class {
    name = "room";
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
    getConnections() {
      return sockets.values();
    }
    broadcast(message: string) {
      for (const socket of sockets.values()) socket.send(message);
    }
  },
  routePartykitRequest: async () => null,
}));

const BUFFER = 100;
const DEFAULT = 30_000;
const SEATS = ["p0", "p1", "p2", "p3", "p4"];

// --- Histories --------------------------------------------------------------

const step = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      k: fc.constant("wait" as const),
      ms: fc.integer({ min: 0, max: 40_000 }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      k: fc.constant("restart" as const),
      ms: fc.integer({ min: 0, max: 40_000 }),
    }),
  },
  fc.record({ k: fc.constant("reset" as const) }),
);
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;
const arbitrary = fc.record({
  ritual: fc.constantFrom("conversion", "cabin", "guns"),
  setting: fc.constantFrom(
    "none",
    "",
    "abc",
    "0",
    "-5",
    "Infinity",
    "1500",
    "20000",
    "30000.5",
  ),
  steps: fc.array(step, { maxLength: 6 }),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;

const wait = (ms: number): Step => ({ k: "wait", ms });
const restart = (ms: number): Step => ({ k: "restart", ms });
const plain = { ritual: "cabin", setting: "none" } as const;
const cases = {
  // The quiz runs to its end, then is over.
  ended: { ...plain, steps: [wait(29_999), wait(1), wait(100)] },
  // The end lands inside the buffer.
  buffer: { ...plain, steps: [wait(30_050)] },
  // A restart halfway: the quiz still ends on its countdown.
  resumed: {
    ...plain,
    ritual: "conversion",
    steps: [restart(10_000), wait(19_999), wait(101)],
  },
  // The server was down past the end: the quiz ends as it comes back.
  late: { ...plain, ritual: "guns", steps: [restart(35_000), wait(100)] },
  // Two restarts in one quiz.
  twice: {
    ...plain,
    steps: [restart(5_000), restart(5_000), wait(19_999), wait(101)],
  },
  // A reset during the quiz, then long past its end.
  reset: {
    ...plain,
    ritual: "guns",
    steps: [wait(5_000), { k: "reset" }, wait(40_000)],
  },
  // A reset after a restart.
  resetRestored: {
    ...plain,
    ritual: "conversion",
    steps: [restart(1_000), { k: "reset" }, wait(40_000)],
  },
  // A configured length, and one the server ignores.
  configured: { ...plain, setting: "1500", steps: [wait(1_499), wait(101)] },
  ignored: { ...plain, setting: "0", steps: [wait(1_600), wait(28_500)] },
} satisfies Record<string, History>;
type State = keyof typeof cases;

// --- Model ------------------------------------------------------------------

type Phase = "quiz" | "done" | "none";
type Expected = {
  phases: Phase[][];
  countdown: ({ start: number; end: number; duration?: number } | null)[];
  reset: number;
  reach: State[];
};

// The quiz length a setting gives: a positive number of milliseconds, else
// 30 seconds.
function lengthOf(setting: string): number {
  const ms = Number(setting === "none" ? undefined : setting);
  return Number.isFinite(ms) && ms > 0 ? ms : DEFAULT;
}

function model(h: History): Expected {
  const length = lengthOf(h.setting);
  const reach = new Set<State>();
  reach.add(length === DEFAULT ? "ignored" : "configured");
  let t = 0;
  let reset = h.steps.length;
  let restarts = 0;
  const phases: Phase[][] = [];
  const countdown: Expected["countdown"] = [];
  for (const [i, s] of h.steps.entries()) {
    const running = reset === h.steps.length;
    if (s.k === "reset" && running) {
      reset = i;
      reach.add(restarts > 0 ? "resetRestored" : "reset");
    }
    if (s.k !== "reset") {
      if (s.k === "restart" && running && t < length + BUFFER) {
        restarts++;
        if (restarts > 1) reach.add("twice");
        reach.add(t + s.ms >= length + BUFFER ? "late" : "resumed");
      }
      t += s.ms;
    }
    if (reset <= i) {
      phases.push(["none"]);
      countdown.push(null);
      continue;
    }
    // The countdown ends at the quiz length; the buffer allows either.
    if (t < length) phases.push(["quiz"]);
    else if (t >= length + BUFFER) {
      phases.push(["done"]);
      reach.add("ended");
    } else {
      phases.push(["quiz", "done"]);
      reach.add("buffer");
    }
    // The Conversion's phone counts down from the length it is sent.
    countdown.push({
      start: 0,
      end: length,
      ...(h.ritual === "conversion" ? { duration: length } : {}),
    });
  }
  return { phases, countdown, reset, reach: [...reach] };
}

// --- Driver -----------------------------------------------------------------

// In-memory durable storage that outlives a server, as Cloudflare's does.
function storage() {
  const data = new Map<string, unknown>();
  return {
    get: async (key: string) => structuredClone(data.get(key)),
    put: async (key: string, value: unknown) => {
      data.set(key, structuredClone(value));
    },
  };
}

// Roles are dealt from this fixed sequence, so a history plays the same way
// each time.
function seeded() {
  let x = 1212;
  return () => {
    x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    return x / 2_147_483_648;
  };
}

type View = {
  value: unknown;
  context: {
    assignments?: Record<string, string>;
    conversionStatus?: {
      state: string;
      round?: { startTime: number; endTime: number; duration: number };
    };
    cabinSearchStatus?: { state: string; startTime?: number; endTime?: number };
    gunsStashStatus?: { state: string; startTime?: number; endTime?: number };
  };
};
const RUNNING = { conversion: "ACTIVE", cabin: "ACTIVE", guns: "DISTRIBUTION" };

type Observe = (checkpoint: string, value: unknown) => void;
async function driver(h: History, observe: Observe) {
  const quiet = vi.spyOn(console, "log").mockImplementation(() => {});
  const random = vi.spyOn(Math, "random").mockImplementation(seeded());
  vi.useFakeTimers({ now: 1_700_000_000_000 });
  sockets.clear();
  setQuizDuration(QUIZ_DURATION_MS);
  const env = h.setting === "none" ? {} : { QUIZ_DURATION_MS: h.setting };
  const disk = storage();
  try {
    const boot = async () => {
      const server = new GameServer({ storage: disk } as never, env as never);
      await server.onStart();
      return server;
    };
    let server = await boot();
    const send = async (seat: string, message: object) => {
      let socket = sockets.get(seat);
      if (!socket) {
        socket = { id: seat, send: () => {} };
        sockets.set(seat, socket);
        await server.onConnect(socket as never, {} as never);
      }
      await server.onMessage(socket as never, JSON.stringify(message));
      await vi.advanceTimersByTimeAsync(0);
    };
    const join = (seat: string) =>
      send(seat, {
        type: seat === "p0" ? "CREATE_LOBBY" : "JOIN_LOBBY",
        playerId: seat,
        playerName: seat,
        playerPhoto: null,
        secret: `secret-${seat}`,
      });
    // What a phone holding `seat` (or none) is shown when it connects.
    const look = async (seat?: string) => {
      let shown: View | undefined;
      const eye = {
        id: `eye-${seat}`,
        send: (raw: string) => {
          shown = JSON.parse(raw).snapshot;
        },
      };
      const seats = (
        server as unknown as { identity: { seats: Map<string, string> } }
      ).identity.seats;
      if (seat) seats.set(eye.id, seat);
      await server.onConnect(eye as never, {} as never);
      seats.delete(eye.id);
      return shown as View;
    };
    for (const seat of SEATS) await join(seat);
    await send("p0", { type: "START_GAME" });
    let leader = "p0";
    for (const seat of SEATS)
      if ((await look(seat)).context.assignments?.[seat] === "CULT_LEADER")
        leader = seat;
    if (h.ritual === "conversion") {
      await send(leader, { type: "START_CONVERSION" });
      for (const seat of SEATS)
        await send(seat, { type: "RESPOND_CONVERSION", accept: true });
    } else if (h.ritual === "cabin") {
      await send("p0", { type: "START_CULT_CABIN_SEARCH" });
      const roles = ["CAPTAIN", "NAVIGATOR", "LIEUTENANT", "CREW", "CREW"];
      for (const [i, seat] of SEATS.entries())
        await send(seat, {
          type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
          role: roles[i],
        });
    } else {
      await send(leader, { type: "START_CULT_GUNS_STASH" });
      for (const seat of SEATS)
        await send(seat, { type: "CONFIRM_CULT_GUNS_STASH_READY" });
    }
    const started = Date.now();
    for (const s of h.steps) {
      if (s.k === "wait") await vi.advanceTimersByTimeAsync(s.ms);
      if (s.k === "restart") {
        // The old server goes with its timers; the storage stays.
        (
          server as unknown as { gameActor: { stop: () => void } }
        ).gameActor.stop();
        sockets.clear();
        // Stopping the game cancelled its timers: none fires while the
        // server is down.
        await vi.advanceTimersByTimeAsync(s.ms);
        server = await boot();
        await vi.advanceTimersByTimeAsync(0);
      }
      if (s.k === "reset") {
        await join("p0");
        await send("p0", { type: "RESET_GAME" });
      }
      const { value, context } = await look();
      const status =
        h.ritual === "conversion"
          ? context.conversionStatus && {
              state: context.conversionStatus.state,
              ...context.conversionStatus.round,
            }
          : h.ritual === "cabin"
            ? context.cabinSearchStatus
            : context.gunsStashStatus;
      const idle = JSON.stringify(value) === '{"playing":"idle"}';
      observe(
        "phase",
        !status && idle
          ? "none"
          : status?.state === RUNNING[h.ritual] && !idle
            ? "quiz"
            : status?.state === "COMPLETED" && idle
              ? "done"
              : `${JSON.stringify(value)} ${status?.state}`,
      );
      observe(
        "countdown",
        status?.startTime === undefined || status.endTime === undefined
          ? null
          : {
              start: status.startTime - started,
              end: status.endTime - started,
              ...("duration" in status ? { duration: status.duration } : {}),
            },
      );
    }
  } catch (error) {
    observe("error", String(error));
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
    setQuizDuration(QUIZ_DURATION_MS);
    random.mockRestore();
    quiet.mockRestore();
    sockets.clear();
  }
}

// --- Laws -------------------------------------------------------------------

type Trace = readonly { checkpoint: string; value: unknown }[];
const seen = (trace: Trace, checkpoint: string) =>
  trace.filter((x) => x.checkpoint === checkpoint).map((x) => x.value);

// Each step's observed phase where the model allows it, else the first
// allowed one, so a difference names the step.
const phasesOf = (
  expected: Expected,
  observed: unknown[],
  from: number,
  to: number,
) => ({
  observed: observed.slice(from, to),
  expected: expected.phases
    .slice(from, to)
    .map((allowed, i) =>
      allowed.includes(observed[from + i] as Phase)
        ? observed[from + i]
        : allowed[0],
    ),
});

const decision = "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-19: ";
const limits =
  "Five seats; nobody answers, picks or allocates during the quiz. Roles come from a fixed random sequence. Restarts come only once the quiz runs.";

oracleProperty<History, Expected>({
  id: "timer-end",
  owns: [
    "party/machine/gameMachine.ts#gameMachine",
    "party/index.ts#GameServer.onStart",
    "party/machine/gameMachine.ts#untilQuizEnds",
    "party/machine/gameMachine.ts#conversionQuiz",
    "party/machine/gameMachine.ts#cabinQuiz",
    "party/machine/gameMachine.ts#gunsQuiz",
    "party/machine/constants.ts#setQuizDuration",
    "party/machine/constants.ts#quizDuration",
  ],
  law: {
    statement:
      "For every quiz, the ritual still runs before the end of the countdown the phones are shown and has ended 100 ms after it, whether the server restarted during the quiz or was down past its end.",
    authority: `party/machine/gameMachine.ts: "Timer starts when entering active state (30 seconds + buffer)". ${decision}a quiz ends on its countdown, across restarts.`,
    limits,
  },
  histories: histories(),
  model,
  reached: (_, __, expected) => expected.reach,
  driver,
  check: (_, trace, expected) => {
    const { observed, expected: owed } = phasesOf(
      expected,
      seen(trace, "phase"),
      0,
      expected.reset,
    );
    return (
      differs("error", "timer-end", seen(trace, "error"), []) ??
      differs("phase", "timer-end", observed, owed) ??
      pass
    );
  },
  calibrations: [
    {
      name: "a restored quiz that never ends",
      law: "timer-end",
      history: { constructed: "resumed" },
      corrupt: (trace) =>
        trace.map((x) =>
          x.checkpoint === "phase" ? { ...x, value: "quiz" } : x,
        ),
    },
  ],
});

oracleProperty<History, Expected>({
  id: "timer-countdown",
  owns: [
    "party/machine/gameMachine.ts#gameMachine",
    "party/index.ts#GameServer.onStart",
    "party/machine/gameMachine.ts#untilQuizEnds",
    "party/machine/gameMachine.ts#conversionQuiz",
    "party/machine/gameMachine.ts#cabinQuiz",
    "party/machine/gameMachine.ts#gunsQuiz",
    "party/machine/constants.ts#setQuizDuration",
    "party/machine/constants.ts#quizDuration",
    "party/machine/gameMachine.ts#answerRitual",
  ],
  law: {
    statement:
      "For every quiz, the countdown the phones are shown runs from the moment the quiz starts for exactly the quiz length (QUIZ_DURATION_MS when it is a positive number of milliseconds, else 30 seconds), and a restart never moves it.",
    authority: `party/machine/constants.ts, setQuizDuration: "Anything but a positive number is ignored, so a missing setting keeps the real duration". ${decision}a restart never moves the countdown.`,
    limits,
  },
  histories: histories(),
  model,
  reached: (_, __, expected) => expected.reach,
  driver,
  check: (_, trace, expected) =>
    differs("error", "timer-countdown", seen(trace, "error"), []) ??
    differs(
      "countdown",
      "timer-countdown",
      seen(trace, "countdown"),
      expected.countdown,
    ) ??
    pass,
  calibrations: [
    {
      name: "a configured length ignored",
      law: "timer-countdown",
      history: { constructed: "configured" },
      corrupt: (trace) =>
        trace.map((x) =>
          x.checkpoint === "countdown"
            ? { ...x, value: { start: 0, end: DEFAULT } }
            : x,
        ),
    },
  ],
});

oracleProperty<History, Expected>({
  id: "timer-reset",
  owns: [
    "party/machine/gameMachine.ts#gameMachine",
    "party/index.ts#GameServer.onStart",
    "party/machine/gameMachine.ts#untilQuizEnds",
    "party/machine/gameMachine.ts#conversionQuiz",
    "party/machine/gameMachine.ts#cabinQuiz",
    "party/machine/gameMachine.ts#gunsQuiz",
    "party/machine/constants.ts#setQuizDuration",
    "party/machine/constants.ts#quizDuration",
  ],
  law: {
    statement:
      "For every voyage the host resets during a quiz, the quiz is gone at once and its timer changes nothing afterwards.",
    authority: `party/machine/gameMachine.ts, RESET_GAME: the voyage goes back to its start. ${decision}a reset quiz stays gone.`,
    limits,
  },
  histories: histories(),
  model,
  reached: (_, __, expected) => expected.reach,
  driver,
  check: (_, trace, expected) => {
    const phases = seen(trace, "phase");
    const { observed, expected: owed } = phasesOf(
      expected,
      phases,
      expected.reset,
      phases.length,
    );
    return (
      differs("error", "timer-reset", seen(trace, "error"), []) ??
      differs("phase", "timer-reset", observed, owed) ??
      pass
    );
  },
  calibrations: [
    {
      name: "a reset quiz that ends later",
      law: "timer-reset",
      history: { constructed: "reset" },
      corrupt: (trace) =>
        trace.map((x) =>
          x.checkpoint === "phase" ? { ...x, value: "done" } : x,
        ),
    },
  ],
});

function histories() {
  return {
    arbitrary,
    runs: 30,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([name, value]) => ({
      name,
      enters: [name],
      build: (): History => value,
    })),
  };
}
