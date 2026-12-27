/**
 * This oracle owns whose time a quiz countdown shows: the table's, whatever
 * the phone's own clock says. It is checked on the clock the game page draws.
 *
 * ```ts
 * phoneClockIs("+30 s"); quizStarts() // → 30 s left, as on every other phone
 * phoneClockIs("-1 h"); reload() // → the same
 * phoneSleeps("8 s") // → 8 s less than before, once it is awake
 * ```
 *
 * Why would a phone show another time? The table sends when the quiz ends, by
 * its own clock, and the phone used to subtract its own. A phone 30 s ahead
 * showed zero for the whole quiz, and one 30 s behind still showed half a
 * minute as the quiz closed.
 *
 * For every quiz, the countdown shows the time the table has left, whatever
 * the phone's own clock says. It may be off by the moment the message takes to
 * arrive. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27.
 *
 * Two parts decide the clock. The end is the table's. The delay is how long
 * the quickest message so far took: the phone cannot tell it from time that
 * the table has left, so it may show that much more, and never less.
 *
 * The model subtracts by the table's clock and allows the delay. The histories
 * vary the quiz, how far the phone's clock is off, by up to a day, and what
 * comes between looks: time, another player's tap, a clock set right or wrong
 * midway, a reload, a page that stops for a while and gets its messages late,
 * and a phone asleep, whose stopwatch stands still.
 *
 * Limits: the end-to-end quiz length of 30 seconds. A message takes the same
 * five milliseconds unless the page has stopped. The countdown oracle owns the
 * second at which the number changes.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration } from "./parts";
import * as phone from "./phone";

const { OTHERS, press, tell } = phone;
const CODE = "AAAAAA";
const LAW = "table-clock";
/** The longest a message takes that reaches a page that runs. */
const DELAY = 5;

// --- Histories --------------------------------------------------------------

const QUIZZES = ["ritual", "leader", "inspection", "stash"] as const;
const skew = fc.oneof(
  fc.integer({ min: -60_000, max: 60_000 }),
  fc.integer({ min: -86_400_000, max: 86_400_000 }),
);
const step = fc.oneof(
  fc.record({
    k: fc.constantFrom("wait", "sleep", "stall"),
    ms: fc.integer({ min: 1, max: 9000 }),
  }),
  fc.record({ k: fc.constant("set" as const), ms: skew }),
  fc.record({
    k: fc.constantFrom("reload", "tap"),
    ms: fc.constant(0),
  }),
);
const arbitrary = fc.record({
  quiz: fc.constantFrom(...QUIZZES),
  skew,
  steps: fc.array(step, { maxLength: 6 }),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;
type Step = History["steps"][number];
const wait: Step = { k: "wait", ms: 4321 };
const cases: Record<string, History> = {
  "ritual ahead": { quiz: "ritual", skew: 30_000, steps: [wait] },
  "ritual behind": { quiz: "ritual", skew: -30_000, steps: [wait] },
  "leader ahead": { quiz: "leader", skew: 30_000, steps: [wait] },
  "inspection ahead": { quiz: "inspection", skew: 30_000, steps: [wait] },
  "stash ahead": { quiz: "stash", skew: 30_000, steps: [wait] },
  "right clock": { quiz: "stash", skew: 0, steps: [wait] },
  reloaded: {
    quiz: "ritual",
    skew: 30_000,
    steps: [wait, { k: "reload", ms: 0 }],
  },
  "clock set": {
    quiz: "ritual",
    skew: 0,
    steps: [{ k: "set", ms: 7000 }, wait, { k: "tap", ms: 0 }],
  },
  slept: { quiz: "ritual", skew: 0, steps: [{ k: "sleep", ms: 8000 }, wait] },
  // The late message must not turn the clock back.
  stalled: {
    quiz: "ritual",
    skew: -30_000,
    steps: [{ k: "stall", ms: 8000 }, wait],
  },
};

function reached({ quiz, skew, steps }: History) {
  const off = Math.abs(skew) >= 2000;
  const has = (k: Step["k"], from = 0) =>
    steps.some((s) => s.k === k && Math.abs(s.ms) >= from);
  return [
    off && skew > 0 && `${quiz} ahead`,
    off && skew < 0 && quiz === "ritual" && "ritual behind",
    !skew && "right clock",
    off && has("reload") && "reloaded",
    has("set", 2000) && "clock set",
    has("sleep", 2000) && "slept",
    has("stall", 2000) && "stalled",
  ].filter((x) => typeof x === "string");
}

// --- Model ------------------------------------------------------------------

const seconds = (ms: number) => Math.max(0, Math.ceil(ms / 1000));
/** Whether the phone may show this many seconds with this much time left. */
const isRight = ({ left, shows }: { left: number; shows: number[] }) =>
  shows.length === 1 &&
  shows[0] >= seconds(left) &&
  shows[0] <= seconds(left + DELAY);

// --- Driver -----------------------------------------------------------------

const all = async (message: (i: number) => phone.Message) => {
  for (const [i, id] of OTHERS.entries()) await tell(CODE, id, message(i));
};
const starts: Record<History["quiz"], () => Promise<void>> = {
  ritual: async () => {
    await tell(CODE, "p0", { type: "START_CONVERSION", initiatorId: "p0" });
    await all(() => ({ type: "RESPOND_CONVERSION", accept: true }));
    await press("Accepted");
  },
  leader: () => starts.ritual(),
  inspection: async () => {
    await tell(CODE, "p0", {
      type: "START_CULT_CABIN_SEARCH",
      initiatorId: "p0",
    });
    await all((i) => ({
      type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
      role: ["CAPTAIN", "NAVIGATOR", "LIEUTENANT"][i] ?? "CREW",
    }));
    await press("Crew Member");
  },
  stash: async () => {
    await tell(CODE, "p0", {
      type: "START_CULT_GUNS_STASH",
      initiatorId: "p0",
    });
    await all(() => ({ type: "CONFIRM_CULT_GUNS_STASH_READY" }));
    await press("I'm Ready");
  },
};
const tap: Record<History["quiz"], phone.Message> = {
  ritual: { type: "SUBMIT_CONVERSION_ACTION", action: "ANSWER_QUIZ" },
  leader: { type: "SUBMIT_CONVERSION_ACTION", action: "ANSWER_QUIZ" },
  inspection: { type: "SUBMIT_CULT_CABIN_SEARCH_ACTION" },
  stash: { type: "SUBMIT_CULT_GUNS_STASH_ACTION" },
};

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([CODE], observe, async () => {
    phone.setClock(h.skew);
    const leads = h.quiz === "leader";
    await phone.scan(CODE);
    await phone.sail(
      CODE,
      leads ? "CULT_LEADER" : "SAILOR",
      ["SAILOR", "SAILOR", "PIRATE", "PIRATE"].concat(
        leads ? "SAILOR" : "CULT_LEADER",
      ),
    );
    await starts[h.quiz]();
    const { conversionStatus, cabinSearchStatus, gunsStashStatus } =
      phone.at(CODE).context;
    const end = (
      conversionStatus?.round ??
      cabinSearchStatus ??
      gunsStashStatus
    )?.endTime as number;
    const look = () => {
      const left = end - phone.time();
      if (left <= 0) return;
      // "0:05" or "5s", alone in its own element.
      const shows = phone
        .texts()
        .map((x) => /^(?:(\d+):(\d\d)|(\d+)s)$/.exec(x))
        .filter((x) => x !== null)
        .map(([, m, s, all]) => (all ? +all : +m * 60 + +s));
      observe("clock", { left, shows });
    };
    look();
    for (const { k, ms } of h.steps) {
      if (k === "wait") await phone.pass(ms);
      if (k === "set") phone.setClock(ms);
      if (k === "reload") await phone.load(window.location.pathname);
      if (k === "tap") await tell(CODE, "p0", { ...tap[h.quiz], answer: "a" });
      if (k === "stall") {
        phone.freeze();
        await tell(CODE, "p0", { ...tap[h.quiz], answer: "b" });
        await phone.pass(ms);
        await phone.thaw();
      }
      if (k === "sleep") {
        await phone.nap(ms);
        await phone.reach();
        await phone.pass(100);
      }
      look();
    }
  });
}

// --- Law --------------------------------------------------------------------

const statement =
  "For every quiz, the countdown shows the time the table has left, whatever the phone's own clock says; it may be off by the moment the message takes to arrive.";
oracleProperty<History, true>({
  id: LAW,
  owns: [
    "app/hooks/useCountdown.ts",
    "app/hooks/useTableClock.ts",
    "party/index.ts#stateUpdate",
  ],
  law: {
    statement,
    authority: `Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: ${statement}`,
    limits:
      "Quizzes of 30 seconds, and a phone's clock off by a day at the most. A message takes five milliseconds unless the page has stopped.",
  },
  histories: {
    arbitrary,
    runs: 25,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([name, value]) => ({
      name,
      enters: [name],
      build: () => value,
    })),
  },
  model: () => true,
  reached,
  driver,
  check: (_, trace) => {
    const seen = (c: string) =>
      trace.filter((x) => x.checkpoint === c).map((x) => x.value);
    const looks = seen("clock") as Parameters<typeof isRight>[0][];
    return (
      differs("error", LAW, seen("error"), []) ??
      differs(
        "clock",
        LAW,
        looks.filter((look) => !isRight(look)),
        [],
      ) ??
      pass
    );
  },
  calibrations: calibration(LAW, "ritual ahead", "clock", {
    left: 29_000,
    shows: [0],
  }),
});
