/**
 * This oracle owns the lobby's Start button: a tap on it starts the voyage,
 * or the lobby says why not.
 *
 * ```ts
 * type("Pirate", 2); tap("Start Voyage") // → the voyage starts, when the screen shows 6/6
 * type("Pirate", 5); tap("Start Voyage") // → "Role counts must ... total the number of players."
 * tap("Start Voyage"); p4.leaves() // → "Need at least 5 sailors to depart!", when four are left
 * ```
 *
 * Which counts decide, when the host has just typed? The screen shows the new
 * ones at once, and the table's follow a moment later. The button used to go
 * by the table's, so it refused counts that the screen showed as right, or
 * sent a Start that the table then dropped without a word.
 *
 * For every tap on Start, the voyage starts or the lobby says why not, judged
 * by the counts on the screen. Decision by Tuomas Ukkola (GitHub toumas),
 * 2026-12-27.
 *
 * Two clocks matter: the table's, and the phone's, which hears of the table
 * five milliseconds late and is heard as late. The model writes down what
 * happens at the table and when the phone knows: the seats, and the total of
 * the counts, which follows the seats as they change. A tap is refused at
 * once by what the screen shows. One that went is refused if the table has
 * changed meanwhile, and then the screen shows why. The driver hosts a real
 * lobby, types counts, lets somebody join or leave or removes them a few
 * milliseconds before or after the tap, and reads the notice at the button
 * right after the tap and once all is quiet. Nothing is said before the tap,
 * the button looks ready only when the tap would go, and a closed notice stays
 * closed.
 *
 * Limits: the phone stays connected and its messages arrive. A notice goes
 * once its reason does, as in the voyage. Which roles a new or a lost seat
 * changes is the deal oracle's.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { OTHERS, press, tell } = phone;
const LAW = "start-voyage";
const LAG = 5;

// --- Histories --------------------------------------------------------------

interface History {
  /** The others at the table. */
  others: number;
  mode: "automatic" | "manual";
  /** What the host types for the pirates, and how long before the next act. */
  edits: { to: number; gap: Gap }[];
  /** Somebody comes or goes this long before the tap, or after it if below 0. */
  cross: { what: "joins" | "leaves" | "is removed"; before: number } | null;
}
type Gap = 0 | 2 | 3 | 8 | 12 | 30;
const GAPS: Gap[] = [0, 2, 3, 8, 12, 30];
const FIT = "fits";
const arbitrary: fc.Arbitrary<History> = fc.record({
  others: fc.integer({ min: 3, max: 6 }),
  mode: fc.constantFrom("automatic", "manual"),
  edits: fc.array(
    fc.record({
      to: fc.integer({ min: 0, max: 5 }),
      gap: fc.constantFrom(...GAPS),
    }),
    { maxLength: 2 },
  ),
  cross: fc.option(
    fc.record({
      what: fc.constantFrom("joins", "leaves", "is removed"),
      // Any earlier, and the phone knows: just another number of others.
      before: fc.constantFrom(-4.5, -1.5, 1.5, 4.5),
    }),
    { nil: null },
  ),
});
const plain: History = {
  others: 5,
  mode: "automatic",
  edits: [],
  cross: null,
};
/** The pirates that fit the seats: the rest are two sailors and a leader. */
const fit = (seats: number) => seats - 3;
const cases: Record<string, History> = {
  [FIT]: plain,
  "by hand": { ...plain, mode: "manual" },
  "too few": { ...plain, others: 3 },
  "typed right, not yet saved": {
    ...plain,
    edits: [
      { to: 0, gap: 30 },
      { to: 3, gap: 3 },
    ],
  },
  "typed wrong, not yet saved": { ...plain, edits: [{ to: 5, gap: 3 }] },
  "typed wrong": { ...plain, edits: [{ to: 5, gap: 30 }] },
  "one too few as it goes": {
    ...plain,
    others: 4,
    cross: { what: "leaves", before: 1.5 },
  },
  "removed, then too few": {
    ...plain,
    others: 4,
    cross: { what: "is removed", before: 1.5 },
  },
  "joined before the edit arrived": {
    ...plain,
    edits: [
      { to: 0, gap: 30 },
      { to: 3, gap: 0 },
    ],
    cross: { what: "joins", before: -1.5 },
  },
  "mended by a join": {
    ...plain,
    edits: [{ to: 4, gap: 0 }],
    cross: { what: "joins", before: -1.5 },
  },
};

// --- Model ------------------------------------------------------------------

type Reason = "few" | "counts" | null;
interface Outcome {
  /** Whether the button looks ready, and what is said, before the tap. */
  before: { isReady: boolean; notice: Reason };
  /** The notice at the button right after the tap, and in the end. */
  now: Reason;
  end: Reason;
  /** And once the host has closed it. */
  closed: Reason;
  sails: boolean;
}
function outcome({ others, edits, cross }: History): Outcome & {
  reached: string[];
} {
  // Time runs from the tap. Each entry changes the table.
  const table: { at: number; seats?: number; total?: number }[] = [];
  const typed: { at: number; total: number }[] = [];
  let at = 0;
  for (const { to, gap } of [...edits].reverse()) {
    at -= gap;
    typed.unshift({ at, total: 3 + to });
  }
  for (const { at, total } of typed) table.push({ at: at + LAG, total });
  if (cross)
    table.push({
      // The host's own tap has yet to reach the table.
      at: (cross.what === "is removed" ? LAG : 0) - cross.before,
      seats: cross.what === "joins" ? 1 : -1,
    });
  table.sort((a, b) => a.at - b.at);
  /** The table as it was then. */
  const then = (time: number) => {
    let seats = others + 1;
    let total = seats;
    for (const entry of table) {
      if (entry.at > time) break;
      seats += entry.seats ?? 0;
      total = entry.total ?? total + (entry.seats ?? 0);
    }
    return { seats, total };
  };
  const reason = ({ seats, total }: { seats: number; total: number }) =>
    seats < 5 ? "few" : total !== seats ? "counts" : null;

  const seen = then(-LAG);
  const last = typed.at(-1);
  const isSaved = !last || last.at + 2 * LAG <= 0;
  const now = reason(isSaved ? seen : { ...seen, total: last.total });
  const sails = !now && !reason(then(LAG));
  const later = reason(then(100));
  const end = sails ? null : now === null || now === later ? later : null;

  const reached: string[] = [];
  if (sails) reached.push(FIT, "by hand");
  if (now === "few") reached.push("too few");
  if (now === "counts") {
    reached.push(isSaved ? "typed wrong" : "typed wrong, not yet saved");
    if (!later) reached.push("mended by a join");
  }
  if (sails && !isSaved && reason(seen) === "counts")
    reached.push("typed right, not yet saved");
  if (!now && later === "few")
    reached.push(
      cross?.what === "leaves"
        ? "one too few as it goes"
        : "removed, then too few",
    );
  if (!now && later === "counts")
    reached.push("joined before the edit arrived");
  const before = { isReady: !now, notice: null };
  return { before, now, end, closed: null, sails, reached };
}

// --- Driver -----------------------------------------------------------------

const WORDS: Record<string, Reason> = {
  "Need at least 5 sailors to depart!": "few",
  "Role counts must be nonnegative, include exactly one Cult Leader, and total the number of players.":
    "counts",
};
function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([], observe, async () => {
    await phone.load("/en/identify?next=create");
    await press("Save Profile");
    await phone.pass(200);
    const code = phone.mine().lobby?.code as string;
    const others = [...OTHERS, "p5"].slice(0, h.others);
    const join = (id: string, wait?: number) =>
      tell(code, id, phone.enter("JOIN_LOBBY", id, `Player ${id}`), wait);
    for (const id of others) await join(id);
    if (h.mode === "manual") await press("Manual");
    const count = (role: string, n: number, wait?: number) =>
      phone.type(`input[aria-label="${role}"]`, String(n), wait);
    await count("Sailor", 2);
    await count("Pirate", fit(h.others + 1));

    // The role counts have a hint in the same words, without its sign.
    const box = () =>
      phone
        .shown("p")
        .find(
          (p) =>
            (p.textContent ?? "") in WORDS &&
            p.previousElementSibling?.tagName === "svg",
        );
    const notice = () => WORDS[box()?.textContent ?? ""] ?? null;
    const acts: { at: number; run: () => Promise<void> }[] = [];
    let at = 0;
    for (const { to, gap } of [...h.edits].reverse()) {
      at -= gap;
      acts.unshift({ at, run: () => count("Pirate", to, 0) });
    }
    acts.push({
      at: 0,
      run: async () => {
        const isReady = phone
          .shown("button")
          .some(
            (b) =>
              b.textContent === "Start Voyage" &&
              !b.classList.contains("text-slate-500"),
          );
        observe("before", { isReady, notice: notice() });
        await press("Start Voyage", undefined, 0);
        observe("now", notice());
      },
    });
    const { cross } = h;
    const gone = others[others.length - 1];
    if (cross)
      acts.push({
        at: -cross.before,
        run: () => {
          if (cross.what === "joins") return join("late", 0);
          if (cross.what === "leaves")
            return tell(code, gone, { type: "LEAVE_LOBBY" }, 0);
          return press("Remove player", `Player ${gone}`, 0);
        },
      });
    acts.sort((a, b) => a.at - b.at);
    let time = acts[0].at;
    for (const act of acts) {
      if (act.at > time) await phone.pass(act.at - time);
      time = act.at;
      await act.run();
    }
    await phone.pass(300);
    observe("end", notice());
    const close = box()?.nextElementSibling;
    if (close) await phone.tap(close);
    observe("closed", notice());
    observe("sails", "playing" in Object(phone.at(code).value));
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Outcome>({
  id: LAW,
  owns: ["app/hooks/useStart.ts"],
  law: {
    statement:
      "For every tap on Start, the voyage starts or the lobby says why not, judged by the counts on the screen.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: a tap on Start starts the voyage or the lobby says why not, judged by the counts on the screen.",
    limits:
      "The phone stays connected and its messages arrive. One player comes or goes around the tap.",
  },
  histories: {
    arbitrary,
    runs: 50,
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
  reached: (h) =>
    outcome(h).reached.filter((s) => s !== "by hand" || h.mode === "manual"),
  driver,
  check: (_, trace, expected) => {
    const looks = ["before", "now", "end", "closed", "sails"] as const;
    const verdicts = looks.map((what) =>
      check(LAW, trace, what, [expected[what]]),
    );
    return verdicts.find((v) => v.kind !== "pass") ?? verdicts[0];
  },
  calibrations: calibration(LAW, "one too few as it goes", "end", null),
});
