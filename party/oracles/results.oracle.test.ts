/**
 * This oracle owns the list of what a voyage has produced for its players to
 * read, which every phone takes its result windows from: the First Captain,
 * each ritual, search and flogging, each player fed to the Kraken, and each
 * request that somebody declined.
 *
 * ```ts
 * actor.send({ type: "FEED_THE_KRAKEN_RESPONSE", playerId: "p8", confirmed: true }) // → p8's result after p7's, which stays
 * actor.send({ type: "START_CONVERSION", initiatorId: "p1" }) // → the last ritual's result is gone, the others stay
 * actor.send({ type: "RESET_GAME", playerId: "p0" }) // → only the First Captain is left
 * ```
 *
 * Why does each result carry the time it came? A phone that slept can only
 * tell a new result from the one its player closed by something that differs
 * between them, and two feedings can say the same and come at once.
 *
 * For every finished result, and each voyage's First Captain, the game keeps
 * it for the phones, told apart from every other, until the voyage ends or is
 * reset; starting a new ritual puts away earlier ritual results, and a reset
 * keeps the First Captain. This is what the phone's own promise rests on: it
 * shows each result until its player closes that one, even if it slept
 * through it (the result windows oracle). Decision by Tuomas Ukkola (GitHub
 * toumas), 2026-12-25.
 *
 * For every request a player declines, the asker is told until they close the
 * message, so the game keeps that answer too, until the asker asks again.
 * Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27.
 *
 * The model numbers the results in the order they come and knows whom each is
 * about, what a search finds after a conversion, and which acts the voyage
 * still allows. The driver plays the game alone, with the clock held still
 * between feedings. It reads the list after every act, and also while a ritual
 * runs and in the lobby between voyages.
 *
 * Limits: a deal made by hand, one act after the other, and nobody leaves. The
 * role a flogging rules out is a draw, so it is checked against the roster.
 * Who may see a search's result is the visibility oracle's.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import type { VoyageResult } from "../machine/types";
import { calibration, check, histories, id, voyage } from "./voyage";

const by = "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-25: ";
const QUIZ = 31_000;

// --- Histories -------------------------------------------------------------

// Eleven players, so that each act has someone of its own: p0 leads the Cult
// and hosts.
const DEAL = [
  "CULT_LEADER",
  "CULTIST",
  ...Array(5).fill("SAILOR"),
  ...Array(4).fill("PIRATE"),
];
const TARGETS = {
  convert: ["p2", "p3", "p4"],
  search: ["p3", "p5"], // p3 may have been converted
  flog: ["p6"],
  feed: ["p7", "p8"],
  win: ["p0"],
  inspect: [""],
  arm: [""],
};
type Deed =
  | "convert"
  | "interrupt" // a ritual that someone calls off
  | "inspect" // the Cult's cabin search
  | "arm" // the Cult's guns stash
  | "search"
  | "flog"
  | "feed"
  | "win" // the Cult Leader is fed
  | "refuse" // someone declines to be fed
  | "refuse search"
  | "refuse flog"
  | "refuse silence"
  | "refuse another" // p10 asks, and not p9 as for every other act
  | "reset"
  | "voyage";
/** The message that begins each act. */
const BEGINS: Partial<Record<Deed, string>> = {
  convert: "START_CONVERSION",
  interrupt: "START_CONVERSION",
  inspect: "START_CULT_CABIN_SEARCH",
  arm: "START_CULT_GUNS_STASH",
  search: "CABIN_SEARCH_REQUEST",
  flog: "FLOGGING_REQUEST",
  feed: "FEED_THE_KRAKEN_REQUEST",
  win: "FEED_THE_KRAKEN_REQUEST",
  refuse: "FEED_THE_KRAKEN_REQUEST",
  "refuse search": "CABIN_SEARCH_REQUEST",
  "refuse flog": "FLOGGING_REQUEST",
  "refuse silence": "OFF_WITH_TONGUE_REQUEST",
  "refuse another": "OFF_WITH_TONGUE_REQUEST",
};
const deeds = fc.array(
  fc.constantFrom<Deed>(
    ...["convert", "search", "feed"].flatMap((x) => [x, x] as Deed[]),
    ...(["interrupt", "inspect", "arm", "flog"] as const),
    ...(["refuse", "reset", "voyage", "win"] as const),
    ...(["refuse search", "refuse flog"] as const),
    ...(["refuse silence", "refuse another"] as const),
  ),
  { maxLength: 12, size: "max" },
);
const NAMED = {
  convert: "ritual",
  interrupt: "called off",
  inspect: "inspected",
  arm: "armed",
} as const;
const RITUALS = {
  convert: "conversion",
  interrupt: "conversion",
  inspect: "cabinSearch",
  arm: "gunsStash",
} as const;

/** What each refusal says, and the act whose limit it shares. */
const REFUSED: Partial<Record<Deed, [string, Deed?, number?]>> = {
  refuse: ["errors.feedTheKrakenDenied", "feed", 2],
  "refuse search": ["errors.cabinSearchDenied", "search", 2],
  "refuse flog": ["errors.floggingDenied", "flog", 1],
  "refuse silence": ["errors.offWithTongueDenied"],
  "refuse another": ["errors.offWithTongueDenied"],
};
const ASKS = ["search", "flog", "feed", "win", ...Object.keys(REFUSED)];

const askerOf = (deed: Deed) => (deed === "refuse another" ? "p10" : "p9");

// --- Model -----------------------------------------------------------------

/** A result: the how-manieth it is of all, its kind and what it says. */
type Entry = [number, VoyageResult["kind"], ...unknown[]];
/** What an act does: whom it is about, or null when the voyage refuses it. */
type Move = { deed: Deed; target: string | null };

function resolve(history: Deed[]): Move[] {
  let used: Partial<Record<Deed, number>> = {};
  let converted: string[] = [];
  let safe: string[] = []; // searched or flogged, and so not to be converted
  return history.map((deed) => {
    if (deed === "reset" || deed === "voyage") {
      used = {};
      converted = [];
      safe = [];
      return { deed, target: "" };
    }
    if (used.win) return { deed, target: null };
    if (deed === "interrupt")
      return { deed, target: used.convert === 3 ? null : "p1" };
    const refusal = REFUSED[deed];
    if (refusal) {
      const [, act, limit] = refusal;
      return { deed, target: act && used[act] === limit ? null : "p1" };
    }
    if (deed === "win" && used.feed === 2) return { deed, target: null };
    const n = used[deed] ?? 0;
    const target =
      deed === "convert" && n < 3
        ? [...TARGETS.convert, "p10"].find(
            (p) => !converted.includes(p) && !safe.includes(p),
          )
        : TARGETS[deed as keyof typeof TARGETS][n];
    if (target === undefined) return { deed, target: null };
    used[deed] = n + 1;
    if (deed === "convert") converted.push(target);
    if (deed === "search" || deed === "flog") safe.push(target);
    return { deed, target };
  });
}

function lists(moves: Move[]) {
  let kept: Entry[] = [[0, "captain"]];
  let roles = [...DEAL];
  let count = 1;
  const reached = new Set<string>();
  const looks = [kept];
  const look = () => looks.push(kept);
  const add = (kind: Entry[1], ...says: unknown[]) => {
    kept = [...kept, [count++, kind, ...says]];
  };
  for (const { deed, target } of moves) {
    // Whoever asks again has read the last answer.
    if (target !== null && ASKS.includes(deed)) {
      const mine = ([, kind, to]: Entry) =>
        kind === "denied" && to === askerOf(deed);
      if (kept.some(mine)) reached.add("asked again");
      kept = kept.filter((entry) => !mine(entry));
      if (kept.some(([, kind]) => kind === "denied"))
        reached.add("another asks");
    }
    const refusal = REFUSED[deed];
    if (target === null) reached.add("refused");
    else if (deed in RITUALS) {
      if (kept.some(([, kind]) => kind === "ritual")) reached.add("put away");
      kept = kept.filter(([, kind]) => kind !== "ritual");
      look(); // while the ritual runs
      if (deed === "convert") roles[Number(target.slice(1))] = "CULTIST";
      add("ritual", RITUALS[deed as keyof typeof RITUALS]);
      reached.add(NAMED[deed as keyof typeof RITUALS]);
    } else if (refusal) {
      add("denied", askerOf(deed), refusal[0]);
      reached.add(`no: ${deed}`);
    } else if (deed === "search") {
      const seat = Number(target.slice(1));
      add("search", "p9", target, roles[seat], DEAL[seat]);
      reached.add(roles[seat] === DEAL[seat] ? "searched" : "convert found");
    } else if (deed === "flog") {
      add("flogging", target, true);
      reached.add("flogged");
    } else if (deed === "feed" || deed === "win") {
      if (kept.some(([, kind]) => kind === "feeding")) reached.add("fed twice");
      add("feeding", target, deed === "win");
      if (deed === "win") reached.add("won");
    } else if (deed === "reset") {
      if (kept.length > 1) reached.add("reset");
      roles = [...DEAL];
      kept = kept.slice(0, 1);
    } else if (deed === "voyage") {
      kept = [];
      look(); // in the lobby
      roles = [...DEAL];
      add("captain");
      reached.add("next voyage");
    }
    look();
  }
  return { looks, reached: [...reached] };
}

// --- Driver ----------------------------------------------------------------

function keep(moves: Move[], observe: (c: string, v: unknown) => void) {
  let now = 1_800_000_000_000;
  const time = vi.spyOn(Date, "now").mockImplementation(() => now);
  voyage(
    DEAL.length,
    true,
    observe,
    (actor, clock) => {
      const send = (type: string, playerId: string, more = {}) =>
        actor.send({ type, playerId, initiatorId: playerId, ...more } as never);
      const players = () => actor.getSnapshot().context.players;
      const everyone = (type: string, more: (i: number) => object) => {
        for (const [i, p] of players()
          .filter((p) => !p.isEliminated)
          .entries())
          send(type, p.id, more(i));
      };
      const times: number[] = [];
      const look = () => {
        const { results } = actor.getSnapshot().context;
        const entries = results.map((r): Entry => {
          if (!times.includes(r.at)) times.push(r.at);
          const n = times.indexOf(r.at);
          if (r.kind === "ritual") return [n, r.kind, r.ritual];
          if (r.kind === "search")
            return [
              n,
              r.kind,
              r.searcherId,
              r.targetPlayerId,
              r.role,
              r.originalRole,
            ];
          if (r.kind === "feeding")
            return [n, r.kind, r.targetPlayerId, r.cultVictory];
          if (r.kind === "captain") return [n, r.kind];
          if (r.kind === "denied") return [n, r.kind, r.to, r.message];
          // The role it rules out is a draw, which the roster shows too.
          const seat = players().find((p) => p.id === r.targetPlayerId);
          return [
            n,
            r.kind,
            r.targetPlayerId,
            !!r.notRole && seat?.notRole === r.notRole,
          ];
        });
        observe("kept", entries);
      };
      const deal = () => {
        send("START_GAME", "p0");
        DEAL.forEach((role, i) => {
          send("SELECT_ROLE", id(i), { role });
          send("CONFIRM_ROLE", id(i));
        });
      };
      const begin = (deed: Deed, targetPlayerId = "p10") =>
        send(BEGINS[deed] as string, askerOf(deed), { targetPlayerId });
      const ritual = (deed: Deed, agree: () => void) => {
        begin(deed);
        look();
        agree();
        clock.increment(QUIZ);
      };
      const ask = (deed: Deed, answer: string) => (target: string) => {
        begin(deed, target);
        send(answer, target, { confirmed: !(deed in REFUSED) });
      };
      const acts: Record<Deed, (target: string) => void> = {
        convert: (targetId) =>
          ritual("convert", () => {
            everyone("RESPOND_CONVERSION", () => ({ accept: true }));
            send("SUBMIT_CONVERSION_ACTION", "p0", {
              action: "PICK_PLAYER",
              targetId,
            });
          }),
        interrupt: () =>
          ritual("interrupt", () =>
            send("RESPOND_CONVERSION", "p1", { accept: false }),
          ),
        inspect: () => {
          const posts = ["CAPTAIN", "NAVIGATOR", "LIEUTENANT"];
          ritual("inspect", () =>
            everyone("CLAIM_CULT_CABIN_SEARCH_ROLE", (i) => ({
              role: posts[i] ?? "CREW",
            })),
          );
        },
        arm: () =>
          ritual("arm", () =>
            everyone("CONFIRM_CULT_GUNS_STASH_READY", () => ({})),
          ),
        search: ask("search", "CABIN_SEARCH_RESPONSE"),
        flog: ask("flog", "FLOGGING_CONFIRMATION_RESPONSE"),
        feed: ask("feed", "FEED_THE_KRAKEN_RESPONSE"),
        win: ask("win", "FEED_THE_KRAKEN_RESPONSE"),
        refuse: ask("refuse", "FEED_THE_KRAKEN_RESPONSE"),
        "refuse search": ask("refuse search", "CABIN_SEARCH_RESPONSE"),
        "refuse flog": ask("refuse flog", "FLOGGING_CONFIRMATION_RESPONSE"),
        "refuse silence": ask("refuse silence", "OFF_WITH_TONGUE_RESPONSE"),
        "refuse another": ask("refuse another", "OFF_WITH_TONGUE_RESPONSE"),
        reset: () => send("RESET_GAME", "p0"),
        voyage: () => {
          send("BACK_TO_LOBBY", "p0");
          look();
          deal();
        },
      };
      deal();
      look();
      for (const [i, { deed, target }] of moves.entries()) {
        // People take their time, but two feedings may come at once. Nobody
        // reads a refusal and asks again within the same millisecond.
        if (deed !== "feed" || moves[i - 1]?.deed in REFUSED) now += 1_000;
        // A refused act is sent all the same, about someone it could be about.
        if (target !== null) acts[deed](target);
        else begin(deed);
        look();
      }
    },
    0.25,
    true,
  );
  time.mockRestore();
}

oracleProperty<Deed[], Entry[][], Move[]>({
  id: "results-kept",
  owns: [
    "party/machine/gameMachine.ts#withResult",
    "party/machine/gameMachine.ts#withoutRituals",
    "party/machine/gameMachine.ts#beginVoyage",
    "party/machine/gameMachine.ts#resetVoyage",
    "party/machine/gameMachine.ts#completeCabinSearch",
    "party/machine/gameMachine.ts#executeFlogging",
    "party/machine/gameMachine.ts#executeFeedTheKraken",
    "party/machine/gameMachine.ts#gameMachine",
  ],
  law: {
    statement:
      "For every finished result, and each voyage's First Captain, the game keeps it for the phones, told apart from every other, until the voyage ends or is reset; starting a new ritual puts away earlier ritual results, and a reset keeps the First Captain. For every request a player declines, it keeps the answer until the asker asks again.",
    authority: `${by}a phone shows every finished result, and each voyage's First Captain, until its player closes that one, even if it slept through it; a new ritual puts away earlier ritual results. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: the asker of a declined request is told, even if they were offline or reloading, until they close the message.`,
    limits:
      "Eleven players on a deal made by hand, acts one after the other. Nobody leaves; who may see a result is the visibility oracle's.",
  },
  histories: histories(deeds, {
    ritual: ["convert"],
    "called off": ["interrupt"],
    inspected: ["inspect"],
    armed: ["arm"],
    "put away": ["convert", "arm"],
    searched: ["search"],
    "convert found": ["convert", "convert", "search"],
    flogged: ["flog"],
    "fed twice": ["feed", "feed"],
    won: ["win", "inspect"],
    refused: ["flog", "flog"],
    "no: refuse": ["refuse"],
    "no: refuse search": ["refuse search"],
    "no: refuse flog": ["refuse flog"],
    "no: refuse silence": ["refuse silence"],
    "asked again": ["refuse", "feed"],
    "no: refuse another": ["refuse another"],
    "another asks": ["refuse another", "feed"],
    reset: ["feed", "flog", "reset"],
    "next voyage": ["feed", "voyage", "feed"],
  }),
  resolve,
  model: (moves) => lists(moves).looks,
  reached: (moves) => lists(moves).reached,
  driver: keep,
  check: (_, trace, expected) => check("results-kept", trace, "kept", expected),
  calibrations: calibration("results-kept", "fed twice", "kept", []),
});
