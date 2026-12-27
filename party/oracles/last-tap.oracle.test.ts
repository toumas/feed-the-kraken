/**
 * This oracle owns which tap counts when a quiz ends: each player's last one
 * before the countdown is over, and the last player the Cult Leader picked.
 *
 * ```ts
 * tap("A."); wait(20_000); tap("C.") // → C, however late before the end
 * pick("p1"); pick("p3") // → p3 is the one the ritual converts
 * ```
 *
 * Why would a late tap be lost? The phone shows the choice the server has
 * confirmed. As the countdown ended it sent that one again, to be safe, and
 * so undid a tap that was still on its way.
 *
 * For every quiz, the player's last tap before the countdown ends is the one
 * that counts, for answers and for the Cult Leader's pick.
 * party/machine/gameMachine.ts: "each player's last answer counts"; for the
 * pick, by decision of Tuomas Ukkola (GitHub toumas), 2026-12-26.
 *
 * The model is the last tap. The driver runs each of the four quizzes on the
 * real server and page, taps at set times before the end, many of them
 * within the ten milliseconds a tap and its answer take, and reads what the
 * table recorded once the quiz is over.
 *
 * Limits: a tap reaches the table within the tenth of a second it waits after
 * the end. The phone stays connected.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { QUIZ_QUESTIONS } from "../../app/data/quiz";
import i18next from "../../app/i18n/i18next";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, OTHERS, pick, press, tell } = phone;
const CODE = "AAAAAA";
const LAW = "last-tap-counts";

// --- Histories --------------------------------------------------------------

const QUIZZES = ["ritual", "leader", "inspection", "stash"] as const;
type Quiz = (typeof QUIZZES)[number];
/** Which of three choices, and how long before the end. */
interface Tap {
  to: number;
  before: number;
}
interface History {
  quiz: Quiz;
  taps: Tap[];
}
const arbitrary: fc.Arbitrary<History> = fc.record({
  quiz: fc.constantFrom(...QUIZZES),
  taps: fc.array(
    fc.record({
      to: fc.integer({ min: 0, max: 2 }),
      before: fc.oneof(
        fc.integer({ min: 1, max: 25 }),
        fc.integer({ min: 1, max: 20_000 }),
      ),
    }),
    { minLength: 1, maxLength: 5 },
  ),
});
const late = [
  { to: 0, before: 9000 },
  { to: 2, before: 3 },
];
const cases = Object.fromEntries(
  QUIZZES.flatMap((quiz): [string, History][] => [
    [`${quiz} late`, { quiz, taps: late }],
    [
      `${quiz} early`,
      { quiz, taps: late.map((t) => ({ ...t, before: t.before + 900 })) },
    ],
  ]),
);

// --- Model ------------------------------------------------------------------

const inOrder = (taps: readonly Tap[]) =>
  [...taps].sort((a, b) => b.before - a.before);
const model = ({ taps }: History) => inOrder(taps).at(-1)?.to;
function reached({ quiz, taps }: History) {
  const [last, previous] = inOrder(taps).reverse();
  if (!previous || previous.to === last.to || previous.before < 100) return [];
  return [`${quiz} ${last.before < 10 ? "late" : "early"}`];
}

// --- Driver -----------------------------------------------------------------

const all = async (message: (i: number) => phone.Message) => {
  for (const [i, id] of OTHERS.entries()) await tell(CODE, id, message(i));
};
const starts: Record<Quiz, () => Promise<void>> = {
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

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([CODE], observe, async () => {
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
    const quiz = () => {
      const c = phone.at(CODE).context;
      return h.quiz === "stash"
        ? c.gunsStashStatus
        : h.quiz === "inspection"
          ? c.cabinSearchStatus
          : c.conversionStatus?.round;
    };
    const end = quiz()?.endTime as number;
    const targets = ["p1", "p2", "p3"];
    const question = quiz()?.playerQuestions?.[ME] as number;
    // The page lists the options in an order of its own.
    const options = leads ? [] : QUIZ_QUESTIONS[question].options;
    const answers = leads ? targets : options.map((option) => option.id);
    for (const { to, before } of inOrder(h.taps)) {
      const wait = end - before - Date.now();
      if (wait > 0) await phone.pass(wait);
      if (leads) await pick(targets[to], 0);
      else {
        const text = i18next.t(options[to].text, { lng: "en" });
        const [button] = phone
          .shown("button")
          .filter((b) => b.textContent?.slice(2) === text);
        await phone.tap(button, 0);
      }
    }
    await phone.pass(end + 1000 - Date.now());
    const recorded = leads
      ? phone.at(CODE).context.conversionStatus?.round?.leaderChoice
      : quiz()?.playerAnswers?.[ME];
    observe("counted", answers.indexOf(recorded as string));
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, number | undefined>({
  id: LAW,
  owns: [
    "party/machine/gameMachine.ts#answerQuiz",
    "party/machine/gameMachine.ts#answerCabinQuiz",
    "party/machine/gameMachine.ts#pickConversionTarget",
  ],
  law: {
    statement:
      "For every quiz, the player's last tap before the countdown ends is the one that counts, for answers and for the Cult Leader's pick.",
    authority:
      "party/machine/gameMachine.ts: \"each player's last answer counts\"; Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: the last tap before the countdown ends counts, for answers and for the Cult Leader's pick.",
    limits:
      "A connected phone, whose tap takes less than the tenth of a second the table waits after the end.",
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
  model,
  reached,
  driver,
  check: (_, trace, expected) => check(LAW, trace, "counted", [expected]),
  calibrations: calibration(LAW, "ritual early", "counted", 0),
});
