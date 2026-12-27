/**
 * This oracle owns a player's confirmed role as their phone has it: the role
 * they confirmed is the one the table holds, and the phone does not ask them
 * to confirm another.
 *
 * ```ts
 * tap("Sailor"); tap("Confirm"); tap("Pirate") // → a Sailor, and no question about a Pirate
 * tap("Sailor"); tap("Cancel"); tap("Pirate"); tap("Confirm") // → a Pirate
 * everyoneConfirms(); // the roles do not match → choose again, with nothing asked yet
 * ```
 *
 * How can a player tap a role after they have confirmed one? The phone shows
 * the roles until the table has answered. A tap in that moment used to change
 * the pick and take its confirmation back, and it opened the question again.
 *
 * For every confirmed pick, it stays as it is until everyone has to choose
 * again or the picking ends. "Once confirmed, your role cannot be changed."
 * (app/i18n/locales/en/common.json); Decision by Tuomas Ukkola (GitHub
 * toumas), 2026-12-26.
 *
 * The model is the last role the player looked at before they confirmed. The
 * driver taps on the real page: some roles they look at and cancel, one that
 * they confirm, and one more tap, from at once to well past the ten
 * milliseconds an answer takes. It reads what the table holds and whether the
 * question is on the screen, then lets the others clash so that everyone
 * chooses again, and reads the screen once more.
 *
 * Limits: the phone stays connected. Who else may pick, and what a round of
 * picks deals, is the picking oracle's.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, OTHERS, press, tell } = phone;
const CODE = "AAAAAA";
const LAW = "confirmed-role-stays";

// --- Histories --------------------------------------------------------------

const ROLES = ["SAILOR", "PIRATE", "CULT_LEADER"] as const;
const NAMES = [/^Sailor/, /^Pirate/, /^Cult Leader/];
interface History {
  /** The roles the player looks at; the last one they confirm. */
  looks: number[];
  /** The role they tap after that, and how many milliseconds later. */
  next: number;
  gap: number;
}
const role = fc.integer({ min: 0, max: 2 });
const arbitrary: fc.Arbitrary<History> = fc.record({
  looks: fc.array(role, { minLength: 1, maxLength: 3 }),
  next: role,
  gap: fc.integer({ min: 0, max: 25 }),
});
const cases: Record<string, History> = {
  "another at once": { looks: [0], next: 1, gap: 0 },
  "the same at once": { looks: [1, 0], next: 0, gap: 2 },
  "after the answer": { looks: [2, 1], next: 0, gap: 20 },
};

// --- Model ------------------------------------------------------------------

const model = ({ looks }: History) => [
  { role: ROLES[looks[looks.length - 1]], confirmed: true, asked: false },
];
function reached({ looks, next, gap }: History) {
  if (gap > 10) return ["after the answer"];
  if (gap === 10) return [];
  return [next === looks.at(-1) ? "the same at once" : "another at once"];
}

// --- Driver -----------------------------------------------------------------

const isAsked = () => phone.texts().includes("Confirm Your Role");

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([CODE], observe, async () => {
    await phone.scan(CODE);
    await tell(CODE, "p0", {
      type: "SET_ROLE_DISTRIBUTION_MODE",
      mode: "manual",
    });
    await tell(CODE, "p0", { type: "START_GAME" });
    for (const [i, look] of h.looks.entries()) {
      if (i) await press("Cancel");
      await press(NAMES[look]);
    }
    await press("Confirm", undefined, 0);
    if (h.gap) await phone.pass(h.gap);
    const [button] = phone
      .shown("button")
      .filter((b) => NAMES[h.next].test(b.textContent ?? ""));
    if (button) await phone.tap(button, 0);
    await phone.pass(50);
    const mine = phone.at(CODE).context.roleSelectionStatus?.selections[ME];
    observe("mine", { ...mine, asked: isAsked() });
    for (const id of OTHERS) {
      await tell(CODE, id, { type: "SELECT_ROLE", role: "CULT_LEADER" });
      await tell(CODE, id, { type: "CONFIRM_ROLE" });
    }
    observe("again", isAsked());
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, ReturnType<typeof model>>({
  id: LAW,
  owns: ["party/machine/gameMachine.ts#pickRole"],
  law: {
    statement:
      "For every confirmed pick, it stays as it is until everyone has to choose again or the picking ends, and the phone asks its player to confirm no other.",
    authority:
      'app/i18n/locales/en/common.json, roleSelection.instruction: "Once confirmed, your role cannot be changed." Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: a confirmed role can no longer be changed.',
    limits: "A connected phone, in a lobby of six.",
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
  check: (_, trace, expected) => {
    const mine = check(LAW, trace, "mine", expected);
    return mine.kind === "pass" ? check(LAW, trace, "again", [false]) : mine;
  },
  calibrations: calibration(LAW, "another at once", "mine", {
    role: "PIRATE",
    confirmed: false,
    asked: true,
  }),
});
