/**
 * This oracle owns how long the feedback window stays: until the player closes
 * it, or two seconds after what they sent from it has arrived.
 *
 * ```ts
 * open(); send(); wait(2000) // → "Thanks for your feedback!", then closed
 * open(); send(); close(); open(); wait(5000) // → still open, with an empty form
 * open(); sendWithoutNetwork(); wait(5000) // → still open, with an error
 * ```
 *
 * Which window do the two seconds belong to? A player who closes the thanks and
 * opens the window again, to add something, lost it in the middle of a word:
 * the first window's two seconds were still running.
 *
 * For every time a player opens the feedback window, it stays open until they
 * close it or two seconds after feedback sent from that opening succeeds.
 * Decision by Tuomas Ukkola (GitHub toumas), 2026-12-28.
 *
 * The model is one opening at a time, with what became of its feedback: nothing
 * yet, on its way, arrived at some time, or failed. It ends with the opening.
 * The driver uses the window on the real lobby page, with a stand-in for the
 * server's answer, closes it with Cancel or a tap beside it, and reads after
 * every step whether it is there, and whether it holds the form, the thanks or
 * the error. The form keeps what was typed until that has arrived.
 *
 * Limits: while the feedback is on its way, the window cannot be closed. The
 * player stays on the page.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const LAW = "feedback";
const CODE = "AAAAAA";
/** How long an answer takes, so that nothing else falls on the same moment. */
const ANSWER = 330;
const THANKS = 2000;
const MESSAGE = "Ahoy";

// --- Histories --------------------------------------------------------------

type Step =
  | "open"
  | "cancel"
  | "tap beside"
  | { send: "arrives" | "is refused" | "gets no network" }
  | { wait: number };
const wait = fc.record({ wait: fc.constantFrom(100, 400, 1500, 2200) });
const close = fc.constantFrom("cancel", "tap beside");
const send = fc.record({
  send: fc.constantFrom("arrives", "is refused", "gets no network"),
});
// Mostly whole openings, one after the other, and any step in between.
const arbitrary = fc
  .array(
    fc.oneof(
      {
        weight: 3,
        arbitrary: fc.tuple(fc.constant("open"), send, wait, close),
      },
      {
        weight: 2,
        arbitrary: fc.tuple(fc.oneof(fc.constant("open"), send, close, wait)),
      },
    ),
    { minLength: 1, maxLength: 10, size: "max" },
  )
  .map(
    (parts) => parts.flat(),
    (steps) => (steps as unknown[]).map((step) => [step]) as never,
  ) as fc.Arbitrary<Step[]>;
const sent: Step[] = ["open", { send: "arrives" }, { wait: 400 }];
const cases: Record<string, Step[]> = {
  "left open": ["open", { wait: 2200 }, { wait: 2200 }],
  cancelled: ["open", "cancel"],
  "tapped beside": ["open", "tap beside"],
  thanked: [...sent, { wait: 1500 }, { wait: 400 }],
  "opened again after the thanks": [
    ...sent,
    "tap beside",
    "open",
    { wait: 100 },
    { wait: 2200 },
  ],
  "sent again after the thanks": [
    ...sent,
    "tap beside",
    "open",
    { send: "arrives" },
    { wait: 1500 },
    { wait: 400 },
    { wait: 1500 },
  ],
  "tapped while sending": ["open", { send: "arrives" }, "cancel", "tap beside"],
  refused: ["open", { send: "is refused" }, { wait: 2200 }, { wait: 400 }],
  "no network": ["open", { send: "gets no network" }, { wait: 2200 }],
  "sent again after an error": [
    "open",
    { send: "is refused" },
    { wait: 400 },
    { send: "arrives" },
    { wait: 400 },
  ],
  "opened again after an error": [
    "open",
    { send: "gets no network" },
    { wait: 400 },
    "cancel",
    "open",
  ],
};

// --- Model ------------------------------------------------------------------

type State = "closed" | "form" | "sending" | "thanks" | "error";
/** What the window shows, and the message in its form, if it has one. */
type Look = [State, string?];
interface Opening {
  sent?: { result: string; answerAt: number };
}
function walk(steps: Step[]) {
  const reached = new Set<string>();
  let now = 0;
  let opening: Opening | null = null;
  let closedFrom: State = "closed";
  let text = "";
  let age = 0;
  const look = (): State => {
    if (!opening) return "closed";
    if (!opening.sent) return "form";
    const { result, answerAt } = opening.sent;
    if (now < answerAt) return "sending";
    if (result !== "arrives") return "error";
    return now < answerAt + THANKS ? "thanks" : "closed";
  };
  const looks = steps.map((step): Look => {
    const before = look();
    if (before === "closed") opening = null;
    if (step === "open") {
      if (!opening) {
        opening = {};
        age = now;
        if (closedFrom === "thanks")
          reached.add("opened again after the thanks");
        if (closedFrom === "error") reached.add("opened again after an error");
      }
    } else if (typeof step === "string") {
      if (before === "sending") reached.add("tapped while sending");
      // The thanks have no Cancel.
      else if (opening && !(before === "thanks" && step === "cancel")) {
        reached.add(step === "cancel" ? "cancelled" : "tapped beside");
        closedFrom = before;
        opening = null;
      }
    } else if ("send" in step) {
      if (opening && (before === "form" || before === "error")) {
        if (before === "error") reached.add("sent again after an error");
        else if (closedFrom === "thanks")
          reached.add("sent again after the thanks");
        opening.sent = { result: step.send, answerAt: now + ANSWER };
        text = MESSAGE;
      }
    } else now += step.wait;
    const last = look();
    if (last === "thanks") reached.add("thanked");
    if (last === "form" && now - age > THANKS) reached.add("left open");
    if (last === "error")
      reached.add(
        opening?.sent?.result === "is refused" ? "refused" : "no network",
      );
    if (last === "closed" && before === "thanks" && typeof step === "object")
      closedFrom = "closed";
    if (opening?.sent?.result === "arrives" && last !== "sending") text = "";
    return last === "closed" || last === "thanks" ? [last] : [last, text];
  });
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

const TITLE = "Send Feedback";
function driver(steps: Step[], observe: (c: string, v: unknown) => void) {
  return phone.withPhone([CODE], observe, async () => {
    await phone.scan(CODE);
    let result = "";
    vi.stubGlobal("fetch", async () => {
      const becomes = result;
      await new Promise((done) => setTimeout(done, ANSWER));
      if (becomes === "gets no network") throw new TypeError("Failed to fetch");
      return { ok: becomes === "arrives" };
    });
    const field = () => phone.shown("#message")[0] as HTMLTextAreaElement;
    const look = (): State => {
      const texts = phone.texts();
      if (texts.some((text) => /^Thanks for your feedback/.test(text)))
        return "thanks";
      if (!field()) return "closed";
      if (field().disabled) return "sending";
      return texts.some((text) => /^Failed to send feedback/.test(text))
        ? "error"
        : "form";
    };
    for (const step of steps) {
      const before = look();
      if (step === "open") {
        // The window covers the button that opens it.
        if (before === "closed") await phone.press(TITLE, undefined, 0);
      } else if (step === "cancel") {
        if (field()) await phone.press("Cancel", undefined, 0);
      } else if (step === "tap beside") {
        const [around] = phone.shown(".fixed > .absolute[aria-hidden]");
        if (around) await phone.tap(around, 0);
      } else if ("send" in step) {
        if (before === "form" || before === "error") {
          result = step.send;
          await phone.type("#message", MESSAGE, 0);
          await phone.press(TITLE, undefined, 0);
        }
      } else await phone.pass(step.wait);
      observe("look", field() ? [look(), field().value] : [look()]);
    }
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<Step[], Look[]>({
  id: LAW,
  owns: ["app/hooks/useSending.ts"],
  law: {
    statement:
      "For every time a player opens the feedback window, it stays open until they close it or two seconds after feedback sent from that opening succeeds.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-28: for every time a player opens the feedback window, it stays open until they close it or two seconds after feedback sent from that opening succeeds.",
    limits:
      "While the feedback is on its way, the window cannot be closed. The player stays on the page.",
  },
  histories: {
    arbitrary,
    runs: 40,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([name, value]) => ({
      name,
      enters: [name],
      build: () => value,
    })),
  },
  model: (steps) => walk(steps).looks,
  reached: (steps) => walk(steps).reached,
  driver,
  check: (_, trace, looks) => check(LAW, trace, "look", looks),
  calibrations: calibration(
    LAW,
    "opened again after the thanks",
    "look",
    "closed",
  ),
});
