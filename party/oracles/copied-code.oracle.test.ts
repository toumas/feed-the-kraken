/**
 * This oracle owns what the lobby says after a tap on Copy Code: a check mark
 * if the ship code was copied, and otherwise that it was not.
 *
 * ```ts
 * tap("Copy Code") // → a check mark, and the code is on the clipboard
 * tap("Copy Code") // → "The code was not copied. ...", when the browser refuses
 * ```
 *
 * Who would know that nothing was copied? The host sees the check mark, turns
 * to the chat and pastes whatever they copied last. A browser may refuse, take
 * its time to ask the player, or offer no clipboard at all, as it does on a
 * page without HTTPS.
 *
 * For every tap on Copy Code, the check mark appears only if the code was
 * copied; otherwise the lobby says it was not. Decision by Tuomas Ukkola
 * (GitHub toumas), 2026-12-27.
 *
 * The model goes by the browser's answer to the latest tap: nothing until it
 * comes, then the mark for two seconds, or the notice until the player closes
 * it. The driver plays the browser on the real lobby page and reads the
 * button, the notice and what the clipboard got at every pause.
 *
 * Limits: a tap comes after the answer to the one before.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const LAW = "copied-code";
const CODE = "AAAAAA";

// --- Histories --------------------------------------------------------------

interface Tap {
  browser: "copies" | "refuses" | "has no clipboard";
  /** Whether it asks the player first. */
  asks: boolean;
  /** Milliseconds until the next look, after its answer. */
  wait: 100 | 1500 | 2500;
  /** The player closes the notice, if there is one. */
  closes: boolean;
}
const arbitrary: fc.Arbitrary<Tap[]> = fc.array(
  fc.record({
    browser: fc.constantFrom("copies", "refuses", "has no clipboard"),
    asks: fc.boolean(),
    wait: fc.constantFrom(100, 1500, 2500),
    closes: fc.boolean(),
  }),
  { minLength: 1, maxLength: 5 },
) as fc.Arbitrary<Tap[]>;
const tap = (browser: Tap["browser"], more: Partial<Tap> = {}): Tap => ({
  browser,
  asks: false,
  wait: 100,
  closes: false,
  ...more,
});
const cases: Record<string, Tap[]> = {
  copied: [tap("copies")],
  "copied a while ago": [tap("copies", { wait: 2500 })],
  "copied again": [
    tap("copies", { wait: 1500 }),
    tap("copies", { wait: 1500 }),
  ],
  "copied after asking": [tap("copies", { asks: true })],
  refused: [tap("refuses")],
  "no clipboard": [tap("has no clipboard")],
  "refused after a copy": [tap("copies"), tap("refuses", { asks: true })],
  "copied after a refusal": [tap("refuses"), tap("copies", { asks: true })],
  "notice stays": [tap("refuses", { wait: 2500 })],
  "notice closed": [tap("refuses", { closes: true })],
};

// --- Model ------------------------------------------------------------------

interface Look {
  mark: boolean;
  notice: boolean;
}
const BLANK: Look = { mark: false, notice: false };
/** After each tap: while the browser asks, after its answer, and at the end. */
const walk = (taps: Tap[]) =>
  taps.map(({ browser, asks, wait, closes }) => {
    const isCopied = browser === "copies";
    const answered = { mark: isCopied, notice: !isCopied };
    const later = isCopied && wait === 2500 ? BLANK : answered;
    return {
      looks: [
        ...(asks && browser !== "has no clipboard" ? [BLANK] : []),
        answered,
        later,
        closes ? { ...later, notice: false } : later,
      ],
      clipboard: isCopied ? CODE : null,
    };
  });
function reached(taps: Tap[]) {
  const states = new Set<string>();
  for (const [i, { browser, asks, wait, closes }] of taps.entries()) {
    const before = taps[i - 1];
    if (browser === "copies") {
      states.add("copied");
      if (wait === 2500) states.add("copied a while ago");
      if (asks) states.add("copied after asking");
      if (before?.browser === "copies" && before.wait === 1500 && wait === 1500)
        states.add("copied again");
      if (before?.browser === "refuses" && asks)
        states.add("copied after a refusal");
    } else {
      states.add(browser === "refuses" ? "refused" : "no clipboard");
      if (wait === 2500) states.add("notice stays");
      if (closes) states.add("notice closed");
      if (browser === "refuses" && before?.browser === "copies" && asks)
        states.add("refused after a copy");
    }
  }
  return [...states];
}

// --- Driver -----------------------------------------------------------------

const ASKS = 700;
function driver(taps: Tap[], observe: (c: string, v: unknown) => void) {
  return phone.withPhone([CODE], observe, async () => {
    await phone.scan(CODE);
    const look = (): Look => ({
      mark: phone
        .shown('button[title="Copy Code"]')
        .some((b) => b.querySelector(".text-green-500") !== null),
      notice: phone.texts().some((text) => /not copied/.test(text)),
    });
    for (const { browser, asks, wait, closes } of taps) {
      let clipboard: string | null = null;
      const writeText = async (text: string) => {
        if (asks) await new Promise((done) => setTimeout(done, ASKS));
        if (browser === "refuses")
          throw new DOMException("Not allowed", "NotAllowedError");
        clipboard = text;
      };
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: browser === "has no clipboard" ? undefined : { writeText },
      });
      await phone.press("Copy Code");
      const looks: Look[] = [];
      if (asks && browser !== "has no clipboard") {
        looks.push(look());
        await phone.pass(ASKS);
      }
      looks.push(look());
      await phone.pass(wait);
      looks.push(look());
      const [notice] = phone
        .shown("p")
        .filter((p) => /not copied/.test(p.textContent ?? ""));
      const close = notice?.parentElement?.querySelector("button");
      if (closes && close) await phone.tap(close);
      looks.push(look());
      observe("tap", { looks, clipboard });
    }
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<Tap[], ReturnType<typeof walk>>({
  id: LAW,
  owns: ["app/hooks/useCopy.ts"],
  law: {
    statement:
      "For every tap on Copy Code, the check mark appears only if the code was copied; otherwise the lobby says it was not.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: the check mark appears only if the code was copied; otherwise the lobby says it was not.",
    limits: "A tap comes after the answer to the one before.",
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
  model: walk,
  reached,
  driver,
  check: (_, trace, expected) => check(LAW, trace, "tap", expected),
  calibrations: calibration(LAW, "refused", "tap", {
    looks: [
      { mark: true, notice: false },
      { mark: true, notice: false },
      { mark: true, notice: false },
    ],
    clipboard: null,
  }),
});
