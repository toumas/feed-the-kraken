/**
 * This oracle owns how long a notice stays on the phone: from the tap or the
 * event it tells of until its player closes it, and never longer than the
 * matter it is about.
 *
 * ```ts
 * p3Cancels(); close() // → "Cancelled by p3" is gone, also after p4 renames or a reload
 * press("Start Voyage") // with four at the table → "Need at least 5 sailors to depart!"
 * p5Joins() // → the notice goes: there are five now
 * ```
 *
 * Why did a closed notice come back? The page copied it from the table on
 * every message, and the table still says who cancelled when somebody only
 * changes their name. The others stayed too long: nothing told them that the
 * search, the elimination or the empty seats they spoke of were over.
 *
 * For every notice or error, once closed it stays closed, and it goes away
 * when the action it belongs to ends. Decision by Tuomas Ukkola (GitHub
 * toumas), 2026-12-26.
 *
 * The model keeps one notice: what brought it, whether it was closed, and
 * whether its matter is over. Four kinds are played on the real pages and
 * server: a cancelled role selection, a post that a silenced player may not
 * claim, a tap by a player who is out of the game, and a Start that is not
 * possible yet. After every step the driver looks for the notice's words.
 *
 * Limits: an answer that a player declined stays until it is closed or the
 * player acts again, since that is the action's end. Whether a player who
 * joins after a cancel sees who cancelled is not judged.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, OTHERS, press, tell } = phone;
const CODE = "AAAAAA";
const LAW = "closed-notices";

// --- Histories --------------------------------------------------------------

const ACTS = {
  cancelled: [
    "cancel",
    "close",
    "rename",
    "join",
    "leave",
    "offline",
    "mode",
    "reload",
    "reconnect",
    "voyage",
  ],
  claim: ["refuse", "close", "claim", "call off", "finish", "again"],
  out: ["tap", "close", "reset", "feed"],
  start: ["tap", "close", "join", "leave", "edit", "fix"],
} as const;
type Kind = keyof typeof ACTS;
type History = {
  [K in Kind]: { about: K; acts: (typeof ACTS)[K][number][] };
}[Kind];
const of = <K extends Kind>(about: K) =>
  fc.record({
    about: fc.constant(about),
    acts: fc.array(fc.constantFrom<(typeof ACTS)[K][number]>(...ACTS[about]), {
      maxLength: 9,
    }),
  });
const arbitrary = fc.oneof(
  { weight: 3, arbitrary: of("cancelled") },
  { weight: 2, arbitrary: of("claim") },
  { weight: 1, arbitrary: of("out") },
  { weight: 3, arbitrary: of("start") },
) as fc.Arbitrary<History>;
const cases: Record<string, History> = {
  ...Object.fromEntries(
    (
      [
        "rename",
        "join",
        "leave",
        "offline",
        "mode",
        "reload",
        "reconnect",
      ] as const
    ).map((then): [string, History] => [
      `cancelled, closed, ${then}`,
      { about: "cancelled", acts: ["cancel", "close", then] },
    ]),
  ),
  "cancelled again": {
    about: "cancelled",
    acts: ["cancel", "close", "cancel"],
  },
  "cancelled, then sailed": { about: "cancelled", acts: ["cancel", "voyage"] },
  "claim closed": { about: "claim", acts: ["refuse", "close", "call off"] },
  "claim called off": { about: "claim", acts: ["refuse", "call off", "again"] },
  "claim finished": { about: "claim", acts: ["refuse", "claim", "finish"] },
  "out closed": { about: "out", acts: ["tap", "close", "reset"] },
  "out no more": { about: "out", acts: ["tap", "reset", "feed"] },
  "start closed": { about: "start", acts: ["tap", "close", "join"] },
  "start possible": {
    about: "start",
    acts: ["join", "join", "tap", "join", "leave"],
  },
  "start fixed": {
    about: "start",
    acts: ["join", "join", "join", "edit", "tap", "fix", "edit"],
  },
};

// --- Model ------------------------------------------------------------------

function walk({ about, acts }: History) {
  let told: string | null = null;
  let closed = false;
  const looks: (string | null)[] = [];
  const reached = new Set<string>();
  const close = () => {
    if (told) closed = true;
    told = null;
  };
  const over = (what: string) => {
    if (told) reached.add(what);
    told = null;
  };

  // The lobby of a cancelled selection.
  let sailed = false;
  // The Cult's search: waiting for claims, over, or called off.
  let search: "claims" | "claimed" | "called off" | "over" = "claims";
  // The table: how many sit there, and whether the counts fit.
  let seats = 2;
  let edited = false;
  let out = true;
  const obstacle = () => (seats < 5 ? "few" : edited ? "counts" : null);

  for (const act of acts) {
    if (about === "cancelled") {
      if (act === "cancel") {
        if (closed) reached.add("cancelled again");
        told = "cancelled";
      } else if (act === "close") close();
      else if (act === "voyage") over("cancelled, then sailed");
      else if (closed && !told && !sailed)
        reached.add(`cancelled, closed, ${act}`);
      if (act === "voyage") sailed = true;
      if (act === "cancel") sailed = false;
    }
    if (about === "claim") {
      if (act === "refuse" && search === "claims") told = "claim";
      if (act === "close") close();
      if (act === "claim" && search === "claims") {
        if (told) reached.add("claim finished");
        search = "claimed";
        told = null;
      }
      if (act === "call off" && (search === "claims" || search === "claimed")) {
        if (closed) reached.add("claim closed");
        search = "called off";
        over("claim called off");
      }
      if (act === "finish" && search === "claimed") search = "over";
      if (act === "again" && search === "called off") search = "claims";
    }
    if (about === "out") {
      if (act === "tap" && out) told = "out";
      if (act === "close") close();
      if (act === "reset") {
        if (closed) reached.add("out closed");
        over("out no more");
        out = false;
      }
      if (act === "feed") out = true;
    }
    if (about === "start") {
      const before = obstacle();
      if (act === "tap" && before) told = before;
      if (act === "close") close();
      if (act === "join" && seats < 7) {
        seats++;
        if (closed) reached.add("start closed");
      }
      if (act === "leave" && seats > 2) {
        seats--;
      }
      if (act === "edit") edited = true;
      if (act === "fix") edited = false;
      if (told && told !== obstacle())
        over(told === "few" ? "start possible" : "start fixed");
    }
    looks.push(told);
  }
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

const WORDS: Record<string, RegExp> = {
  cancelled: /^Cancelled by Player p\d$/,
  claim: /^You cannot claim Captain because/,
  out: /^You've been eliminated and cannot/,
  few: /^Need at least 5 sailors/,
  counts: /^Role counts must be nonnegative/,
};

function driver(
  { about, acts }: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  return phone.withPhone([CODE], observe, async () => {
    const table = () => phone.at(CODE).context;
    const host = (message: phone.Message) => tell(CODE, "p0", message);
    /** The box of a notice: its words, and the button that closes it. */
    const box = (kind: string) =>
      phone
        .shown("p")
        .find(
          (p) =>
            WORDS[kind].test(p.textContent ?? "") &&
            p.nextElementSibling?.matches("button") &&
            p.nextElementSibling.textContent === "",
        );
    const look = () => Object.keys(WORDS).find((kind) => box(kind)) ?? null;
    const close = async () => {
      const kind = look();
      const button = kind && box(kind)?.nextElementSibling;
      if (button) await phone.tap(button);
    };
    let next = 5;
    const join = async () => {
      const id = `p${next++}`;
      await tell(CODE, id, phone.enter("JOIN_LOBBY", id, `Player ${id}`));
      return id;
    };
    const feedMe = async () => {
      await host({ type: "FEED_THE_KRAKEN_REQUEST", targetPlayerId: ME });
      await press("Accept Fate");
      await press("Done", "Fed to the Kraken");
    };
    const inspect = () =>
      host({ type: "START_CULT_CABIN_SEARCH", initiatorId: "p0" });
    const isAt = (state: string) =>
      JSON.stringify(phone.at(CODE).value).includes(state);

    const joined: string[] = [];
    const play: Record<Kind, Record<string, () => Promise<unknown>>> = {
      cancelled: {
        cancel: async () => {
          await host({ type: "SET_ROLE_DISTRIBUTION_MODE", mode: "manual" });
          await host({ type: "START_GAME" });
          await tell(CODE, "p1", { type: "CANCEL_ROLE_SELECTION" });
        },
        rename: () =>
          tell(CODE, "p2", {
            type: "UPDATE_PROFILE",
            name: `Player p${next}`,
            photoUrl: null,
          }),
        join,
        leave: async () => {
          // Five have to stay for the next selection.
          await join();
          await tell(CODE, `p${next - 1}`, { type: "LEAVE_LOBBY" });
        },
        offline: async () => {
          await phone.lose(CODE, "p3");
          await tell(CODE, "p3", phone.enter("JOIN_LOBBY", "p3", "Player p3"));
        },
        mode: () =>
          host({ type: "SET_ROLE_DISTRIBUTION_MODE", mode: "automatic" }),
        reload: () => phone.load(window.location.pathname),
        reconnect: async () => {
          await phone.drop();
          await phone.back();
        },
        voyage: async () => {
          await host({ type: "SET_ROLE_DISTRIBUTION_MODE", mode: "automatic" });
          await host({ type: "START_GAME" });
          await host({ type: "BACK_TO_LOBBY" });
        },
      },
      claim: {
        refuse: async () => {
          if (phone.shown("button").some((b) => b.textContent === "Captain"))
            await press("Captain");
        },
        claim: async () => {
          if (phone.shown("button").some((b) => b.textContent === "Captain"))
            await press("Crew Member");
        },
        "call off": async () => {
          if (table().cabinSearchStatus?.state !== "SETUP") return;
          await tell(CODE, "p1", { type: "CANCEL_CULT_CABIN_SEARCH" });
          await press("Done");
        },
        finish: async () => {
          if (
            !isAt("cultCabinSearch") ||
            !table().cabinSearchStatus?.claims[ME]
          )
            return;
          const posts = ["CAPTAIN", "NAVIGATOR", "LIEUTENANT"];
          for (const [i, id] of OTHERS.entries())
            await tell(CODE, id, {
              type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
              role: posts[i] ?? "CREW",
            });
          await phone.pass(31_000);
          await press("Return to Ship");
        },
        again: async () => {
          if (table().cabinSearchStatus?.state === "CANCELLED") await inspect();
        },
      },
      out: {
        tap: () =>
          press("Flogging").then(async () => {
            // In the game, it opens the screen instead.
            if (phone.texts().includes("Flog Player")) await press("Cancel");
          }),
        reset: () => host({ type: "RESET_GAME" }),
        feed: async () => {
          if (!table().players.find((p) => p.id === ME)?.isEliminated)
            await feedMe();
        },
      },
      start: {
        tap: async () => {
          const { players, roleCounts } = table();
          const total = Object.values(roleCounts).reduce((n, c) => n + c, 0);
          if (players.length < 5 || total !== players.length)
            await press("Start Voyage");
        },
        join: async () => {
          if (table().players.length < 7) joined.push(await join());
        },
        leave: async () => {
          const id = joined.pop();
          if (id) await tell(CODE, id, { type: "LEAVE_LOBBY" });
        },
        edit: () => phone.type('input[aria-label="Cultist"]', "9"),
        fix: async () => {
          if (phone.texts().includes("Reset to automatic defaults"))
            await press("Reset to automatic defaults");
        },
      },
    };

    await phone.scan(CODE);
    if (about === "claim" || about === "out")
      await phone.sail(CODE, "SAILOR", [
        "SAILOR",
        "SAILOR",
        "PIRATE",
        "PIRATE",
        "CULT_LEADER",
      ]);
    if (about === "claim") {
      await host({ type: "OFF_WITH_TONGUE_REQUEST", targetPlayerId: ME });
      await press("Accept");
      await inspect();
    }
    if (about === "out") await feedMe();
    if (about === "start") {
      // I host with one other at the table.
      for (const id of OTHERS) await tell(CODE, id, { type: "LEAVE_LOBBY" });
      await join();
    }
    for (const act of acts) {
      await (act === "close" ? close() : play[about][act]());
      observe("notice", look());
    }
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, (string | null)[]>({
  id: LAW,
  owns: [
    "app/hooks/useUnread.ts",
    "app/hooks/useWaiting.ts",
    "party/machine/gameMachine.ts#cancelPicks",
  ],
  law: {
    statement:
      "For every notice or error, once closed it stays closed, and it goes away when the action it belongs to ends.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: a notice or error stays closed once closed, and goes away when the action it belongs to ends.",
    limits:
      "Four kinds: a cancelled role selection, a post a silenced player may not claim, a tap by a player who is out, a Start that is not possible. A declined request stays until closed.",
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
  model: (history) => walk(history).looks,
  reached: (history) => walk(history).reached,
  driver,
  check: (_, trace, expected) => check(LAW, trace, "notice", expected),
  calibrations: calibration(LAW, "cancelled again", "notice", null),
});
