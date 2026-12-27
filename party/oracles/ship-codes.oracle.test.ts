/**
 * This oracle owns how the join page reads a ship code: the same code, however
 * it is spaced or hyphenated.
 *
 * ```ts
 * paste("XP7 K9L") // → on the way to XP7K9L
 * type(" xp7-k9l") // → the same
 * paste("XP7 K9"); tap("Board Ship") // → "Please enter a valid ship code (at least 6 characters)."
 * ```
 *
 * Why did a pasted code go wrong? The box took six characters, whichever they
 * were. A space copied along with the code pushed out its last letter, and the
 * player was told that there is no such lobby.
 *
 * For every ship code typed or pasted, spaces and dashes do not count.
 * Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27. A code has six
 * characters, and small letters are as good as capitals.
 *
 * The model knows the code before the spaces and dashes went in. The driver
 * pastes it on the real join page, or types it one key at a time, taps Board
 * Ship if the page still waits, and reads the box and where the player goes.
 *
 * Limits: the code is made of the letters and digits that lobbies have. What
 * comes after the sixth is cut off, as the box has always done.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const LAW = "ship-codes";
const BOX = "input";

// --- Histories --------------------------------------------------------------

const GAPS = [" ", "-", "\t", "\u00a0", "\u2013", "\u2011", "\u2014", " - "];
const KEYS = [..."ABCXYZabcxyz0189"];
interface History {
  /** Each character of the code, with what stands before it. */
  keys: { gap: string; key: string }[];
  /** What stands after the last one. */
  tail: string;
  isPasted: boolean;
}
const gap = fc.oneof(
  { weight: 3, arbitrary: fc.constant("") },
  { weight: 2, arbitrary: fc.constantFrom(...GAPS) },
);
const arbitrary: fc.Arbitrary<History> = fc.record({
  keys: fc.array(fc.record({ gap, key: fc.constantFrom(...KEYS) }), {
    minLength: 0,
    maxLength: 8,
    size: "max",
  }),
  tail: gap,
  isPasted: fc.boolean(),
});
const written = (gaps: string[], tail = "", isPasted = true): History => ({
  keys: gaps.map((gap, i) => ({ gap, key: "Ab1Yz9XX"[i] })),
  tail,
  isPasted,
});
const none = ["", "", "", "", "", ""];
const cases: Record<string, History> = {
  "as it is": written(none),
  "a space before": written([" ", "", "", "", "", ""]),
  "a space after": written(none, " "),
  "a space inside": written(["", "", "", " ", "", ""]),
  "a dash inside": written(["", "", "", "-", "", ""]),
  "another dash inside": written(["", "", "", "\u2013", "", ""]),
  "typed with a space": written(["", "", "", " ", "", ""], "", false),
  "too short, spaced": written(["", "", " ", "", " - "], " "),
  "too long": written([...none, "", ""]),
  empty: written([]),
};

// --- Model ------------------------------------------------------------------

interface Outcome {
  box: string;
  /** The lobby the player is on the way to. */
  goes: string | null;
  error: boolean;
}
function outcome({ keys }: History): Outcome {
  const code = keys
    .slice(0, 6)
    .map(({ key }) => key.toUpperCase())
    .join("");
  const isWhole = keys.length >= 6;
  return { box: code, goes: isWhole ? code : null, error: !isWhole };
}
function reached({ keys, tail, isPasted }: History) {
  const [before, ...inside] = keys.map(({ gap }) => gap);
  const has = (...gaps: string[]) =>
    inside.slice(0, 5).some((g) => gaps.includes(g));
  if (!keys.length) return ["empty"];
  if (keys.length < 6)
    return before || tail || inside.some(Boolean) ? ["too short, spaced"] : [];
  const states: [boolean, string][] = [
    [!before && !tail && !inside.some(Boolean), "as it is"],
    [isPasted && before !== "", "a space before"],
    [tail !== "", "a space after"],
    [isPasted && has(" "), "a space inside"],
    [isPasted && has("-", " - "), "a dash inside"],
    [isPasted && has("\u2013", "\u2011", "\u2014"), "another dash inside"],
    [!isPasted && has(" "), "typed with a space"],
    [keys.length > 6, "too long"],
  ];
  return states.filter(([is]) => is).map(([, name]) => name);
}

// --- Driver -----------------------------------------------------------------

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([], observe, async () => {
    await phone.load("/en/join");
    const text = h.keys.map(({ gap, key }) => gap + key).join("") + h.tail;
    const box = () => (phone.shown(BOX)[0] as HTMLInputElement).value;
    if (h.isPasted) {
      if (text) await phone.type(BOX, text, 0);
    } else for (const key of text) await phone.type(BOX, box() + key, 0);
    const typed = box();
    // A whole code takes the player along by itself.
    await phone.pass(0);
    const isHere = () => window.location.pathname === "/en/join";
    if (isHere()) await phone.press("Board Ship");
    const { search } = window.location;
    observe("outcome", {
      box: typed,
      goes: isHere() ? null : new URLSearchParams(search).get("code"),
      error: phone.texts().some((t) => /enter a valid ship code/.test(t)),
    });
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Outcome>({
  id: LAW,
  owns: ["app/utils/ship-code.ts"],
  law: {
    statement:
      "For every ship code typed or pasted, spaces and dashes do not count.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: spaces and dashes do not count in a ship code that is typed or pasted.",
    limits:
      "Up to eight letters and digits; what comes after the sixth is cut off.",
  },
  histories: {
    arbitrary,
    runs: 60,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([name, value]) => ({
      name,
      enters: [name],
      build: () => value,
    })),
  },
  model: outcome,
  reached,
  driver,
  check: (_, trace, expected) => check(LAW, trace, "outcome", [expected]),
  calibrations: calibration(LAW, "a space before", "outcome", {
    box: " AB1YZ",
    goes: " AB1YZ",
    error: false,
  }),
});
