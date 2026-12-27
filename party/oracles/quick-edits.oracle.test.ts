/**
 * This oracle owns edits that build on each other: the host's role counts and
 * the Cult Leader's guns, where every tap sends the whole table of numbers.
 *
 * ```ts
 * type("Sailor", 3); type("Pirate", 2) // → 3 Sailors and 2 Pirates, however quickly
 * plus("p1"); plus("p1"); minus("p1") // → one gun, and the screen never jumps back
 * type("Sailor", 4) // the message is lost → after 10 s the screen shows the table's number
 * ```
 *
 * Why does speed matter? The screen used to show the server's numbers, and an
 * edit made before the server answered was built on the old ones, so it put
 * the one before it back. Holding on to the player's own numbers has a trap
 * too: an answer to an earlier edit looks like the answer to a later one when
 * the player goes there and back again.
 *
 * For every series of role-count edits by the host, each edit counts, however
 * quickly they are made. Decision by Tuomas Ukkola (GitHub toumas),
 * 2026-12-26. CultGunsStashView promises the same of guns: "quick taps made
 * before the server answers all count", and to drop an edit "if the server
 * never confirms".
 *
 * The model is a pad of numbers that the player writes on. The driver types
 * and taps on the real pages, from no pause at all to well past the ten
 * milliseconds an answer takes, and may lose one message. The network may also
 * hold the answers back for five seconds before the last edit, which must not
 * undo the ones before it. The driver reads the screen right after every edit,
 * and the screen and the table once all is quiet.
 *
 * Limits: one player edits, and nobody joins, leaves or resets the counts
 * meanwhile. The Cult Leader's number is fixed.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration } from "./parts";
import * as phone from "./phone";

const { OTHERS, press, shown, tell } = phone;
const CODE = "AAAAAA";
const LAW = "quick-edits";

// --- Histories --------------------------------------------------------------

interface Edit {
  at: number; // which of three numbers
  to: number; // the new count, or a gun more (even) or less (odd)
  gap: number; // milliseconds until the next edit
}
interface History {
  what: "counts" | "guns";
  edits: Edit[];
  /** The edit whose message the network loses, if any. */
  lost: number | null;
  /** The phone is reconnecting before the last edit, so the tap is ignored. */
  away: boolean;
  /** No answer arrives until the last edit, made five seconds later. */
  stalled: boolean;
}
const seldom = () =>
  fc.integer({ min: 0, max: 5 }).map(
    (n) => n === 0,
    (is) => (is ? 0 : 1),
  );
const arbitrary: fc.Arbitrary<History> = fc.record({
  what: fc.constantFrom("counts", "guns"),
  edits: fc.array(
    fc.record({
      at: fc.integer({ min: 0, max: 2 }),
      to: fc.integer({ min: 0, max: 5 }),
      gap: fc.integer({ min: 0, max: 25 }),
    }),
    { minLength: 1, maxLength: 7 },
  ),
  lost: fc.option(fc.integer({ min: 0, max: 6 }), { nil: null, freq: 4 }),
  away: seldom(),
  stalled: seldom(),
});
const edits = (gap: number, ...list: [number, number][]): Edit[] =>
  list.map(([at, to]) => ({ at, to, gap }));
const usual = { lost: null, away: false, stalled: false } as const;
const counts = { what: "counts", ...usual } as const;
const guns = { what: "guns", ...usual } as const;
const cases: Record<string, History> = {
  "counts quick": { ...counts, edits: edits(0, [0, 3], [1, 2], [2, 1]) },
  "counts slow": { ...counts, edits: edits(25, [0, 3], [1, 2]) },
  // The first answer comes as the third edit is on its way.
  "counts there and back": {
    ...counts,
    edits: [...edits(1, [0, 3], [0, 2]), ...edits(9, [0, 3], [1, 1])],
  },
  "counts last lost": { ...counts, edits: edits(25, [0, 3], [0, 5]), lost: 1 },
  "counts one lost": {
    ...counts,
    edits: edits(2, [0, 3], [1, 2], [2, 1]),
    lost: 1,
  },
  "counts away": { ...counts, edits: edits(5, [0, 3], [1, 2]), away: true },
  "counts stalled": {
    ...counts,
    edits: edits(5, [0, 3], [1, 2]),
    stalled: true,
  },
  "guns stalled": {
    ...guns,
    edits: edits(5, [0, 0], [1, 0]),
    stalled: true,
  },
  "guns away": { ...guns, edits: edits(5, [0, 0], [1, 0]), away: true },
  "guns quick": { ...guns, edits: edits(0, [0, 0], [1, 0], [0, 0]) },
  "guns slow": { ...guns, edits: edits(25, [0, 0], [1, 0], [0, 1]) },
  "guns one lost": {
    ...guns,
    edits: edits(2, [0, 0], [1, 0], [2, 0]),
    lost: 1,
  },
  "guns there and back": {
    ...guns,
    edits: [...edits(1, [0, 0], [0, 1]), ...edits(9, [0, 0], [1, 0])],
  },
  "guns last lost": { ...guns, edits: edits(25, [0, 0], [1, 0]), lost: 1 },
};

// --- Model ------------------------------------------------------------------

const STALL = 5000;
function walk({ what, edits: list, lost, away, stalled }: History) {
  let pad = [0, 0, 0];
  let table = pad;
  const looks: number[][] = [];
  const reached = new Set<string>();
  let sent = 0;
  let quiet = 1000;
  const before: string[] = [];
  for (const [i, { at, to, gap }] of list.entries()) {
    const isStalled = stalled && i === list.length - 1;
    if (isStalled) quiet += STALL;
    const next = [...pad];
    if (what === "counts") next[at] = to;
    else if (to % 2) next[at] = Math.max(0, pad[at] - 1);
    else if (pad[0] + pad[1] + pad[2] < 3) next[at]++;
    if (away && i === list.length - 1) {
      if (`${next}` !== `${pad}`) reached.add(`${what} away`);
      looks.push(pad);
      continue;
    }
    if (`${next}` !== `${pad}`) {
      if (sent && isStalled) reached.add(`${what} stalled`);
      if (sent && quiet < 10) reached.add(`${what} quick`);
      if (sent && quiet > 10) reached.add(`${what} slow`);
      if (quiet < 10 && before.includes(`${next}`))
        reached.add(`${what} there and back`);
      before.push(`${next}`);
      const isLast = sent++ === lost;
      if (!isLast) table = next;
      reached.delete(`${what} last lost`);
      if (isLast) reached.add(`${what} last lost`);
      else if (lost !== null && sent > lost + 1)
        reached.add(`${what} one lost`);
      quiet = 0;
      pad = next;
    }
    quiet += gap;
    looks.push(pad);
    // Ten seconds without an answer never pass between two edits.
  }
  return { looks, table, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

const ROLES = ["Sailor", "Pirate", "Cultist"];
const KEYS = ["SAILOR", "PIRATE", "CULTIST"] as const;
const PLAYERS = ["p0", "p1", "p2"];
/** A player's row on the guns screen: less, the count, more. */
function row(id: string) {
  const name = shown("span").find((e) => e.textContent === `Player ${id}`);
  let box: Element | null | undefined = name;
  while (box && box.querySelectorAll("button").length !== 2)
    box = box.parentElement;
  const [less, more] = box?.querySelectorAll("button") ?? [];
  return { less, more, count: Number(less?.nextElementSibling?.textContent) };
}

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([CODE], observe, async () => {
    await phone.scan(CODE);
    if (h.what === "counts") {
      // Whoever is left hosts the lobby; I start from no role but the leader.
      for (const id of OTHERS) await tell(CODE, id, { type: "LEAVE_LOBBY" });
    } else {
      const others = ["SAILOR", "SAILOR", "PIRATE", "PIRATE", "SAILOR"];
      await phone.sail(CODE, "CULT_LEADER", others);
      await press("Cult's Guns Stash");
      for (const id of OTHERS)
        await tell(CODE, id, { type: "CONFIRM_CULT_GUNS_STASH_READY" });
    }
    const screen = () =>
      h.what === "counts"
        ? ROLES.map((role) =>
            Number(
              (shown(`input[aria-label="${role}"]`)[0] as HTMLInputElement)
                .value,
            ),
          )
        : PLAYERS.map((id) => row(id).count);
    const table = () => {
      const { roleCounts, gunsStashStatus } = phone.at(CODE).context;
      return h.what === "counts"
        ? KEYS.map((role) => roleCounts[role])
        : PLAYERS.map((id) => gunsStashStatus?.distribution?.[id] ?? 0);
    };
    let sent = 0;
    if (h.stalled) phone.freeze();
    for (const [i, { at, to, gap }] of h.edits.entries()) {
      if (h.stalled && i === h.edits.length - 1) await phone.pass(STALL);
      if (h.away && i === h.edits.length - 1) await phone.drop();
      const before = `${screen()}`;
      if (sent === h.lost) phone.loseNext();
      if (h.what === "counts")
        await phone.type(`input[aria-label="${ROLES[at]}"]`, `${to}`, 0);
      else await phone.tap(row(PLAYERS[at])[to % 2 ? "less" : "more"], 0);
      if (`${screen()}` !== before) sent++;
      observe("screen", screen());
      if (gap) await phone.pass(gap);
    }
    phone.keepNext();
    if (h.stalled) await phone.thaw();
    if (h.away) await phone.back();
    await phone.pass(11_000);
    observe("settled", { screen: screen(), table: table() });
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, ReturnType<typeof walk>>({
  id: LAW,
  owns: ["app/hooks/useDraft.ts"],
  law: {
    statement:
      "For every series of role-count edits by the host, each edit counts, however quickly they are made; so do the Cult Leader's taps on guns, and an edit the table never got is dropped.",
    authority:
      'Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: every role-count edit by the host counts, however quickly they are made; of the guns screen, now app/hooks/useDraft.ts: "quick edits made before the server answers all count", and one the server never confirms is dropped; app/context/seat.ts: "A phone that is reconnecting ignores the tap".',
    limits:
      "One player edits, and nobody joins, leaves or resets the counts meanwhile.",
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
  reached: (h) => walk(h).reached,
  driver,
  check: (_, trace, { looks, table }) => {
    const seen = (c: string) =>
      trace.filter((x) => x.checkpoint === c).map((x) => x.value);
    return (
      differs("error", LAW, seen("error"), []) ??
      differs("screen", LAW, seen("screen"), looks) ??
      differs("settled", LAW, seen("settled"), [{ screen: table, table }]) ??
      pass
    );
  },
  calibrations: calibration(LAW, "counts slow", "settled", {
    screen: [0, 2, 0],
    table: [0, 2, 0],
  }),
});
