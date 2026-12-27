/**
 * This oracle owns which results a phone shows: each one the voyage has
 * produced for its player, from the First Captain on, until the player has
 * closed it.
 *
 * ```ts
 * useGame().feedTheKrakenResult // → p1's, also when the phone slept through it
 * // p2 is fed while p1's is unread → still p1's
 * feedTheKrakenResult.close() // → p2's next, which stays closed after a reload once closed
 * ```
 *
 * Why is it not enough to open a window when its action ends? A phone in a
 * pocket misses the start and the end alike. It wakes to a finished result
 * and has to tell it from the one its player closed an hour ago, which looks
 * the same. And the table does not wait: the next feeding may be over before
 * the first one has been read.
 *
 * For every finished result, and each voyage's First Captain, the phone shows
 * it until the player closes that one, even if it slept through it; starting
 * a new ritual puts away earlier ritual results. Decisions by Tuomas Ukkola
 * (GitHub toumas), 2026-12-24 and 2026-12-25. For every phone, the page
 * renders where there is no browser, as it does first on the server.
 *
 * The model is the list of results the player has not closed. A ritual clears
 * the ritual results before it, a new voyage or a reset clears them all, and
 * nothing else does. The driver plays voyages on the real server while my phone
 * is awake, offline, frozen with its socket open, or closed. It reads the
 * windows off the app's own page after every step, closes them with their own
 * buttons, and in the end closes all that are left. The list the phones read
 * them from is the results oracle's.
 *
 * Limits: two results of one kind are shown one after the other, the oldest
 * first, and a ritual's result covers the screen of a search until it is
 * closed. A reset keeps the voyage and its First Captain, so an announcement
 * closed before it stays closed. My player stays in the game: the page keeps
 * the ritual screens from a player who is out. A result ends with its voyage.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { vi } from "vitest";
import { GameProvider } from "../../app/context/GameContext";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, press, tell, use } = phone;
const CODE = "AAAAAA";
const by = "Decision by Tuomas Ukkola (GitHub toumas), ";

// --- Histories --------------------------------------------------------------

const NAPS = ["awake", "offline", "frozen", "closed"] as const;
type Nap = (typeof NAPS)[number];
/** What happens at the table, and how often it comes up. */
const ACTS = {
  convert: 3,
  interrupt: 1, // a ritual that someone calls off
  inspect: 1, // the Cult's cabin search
  arm: 1, // the Cult's guns stash
  search: 2, // I am the Captain who searches
  spy: 1, // another Captain searches
  flog: 1,
  feed: 3,
  feed_two: 1, // in the same instant
  refuse: 1, // someone declines to be fed
  reset: 1,
  voyage: 2,
} as const;
type Act = keyof typeof ACTS;
const KINDS = ["captain", "ritual", "search", "flogging", "kraken"] as const;
type Kind = (typeof KINDS)[number];
type Step = `${Act} ${Nap}` | `read ${Kind}` | "reload -";

const steps: fc.Arbitrary<Step[]> = fc.array(
  fc.oneof(
    ...(Object.keys(ACTS) as Act[]).map((act) => ({
      weight: ACTS[act],
      arbitrary: fc.constantFrom(...NAPS.map((nap): Step => `${act} ${nap}`)),
    })),
    {
      weight: 12,
      arbitrary: fc.constantFrom(...KINDS.map((kind): Step => `read ${kind}`)),
    },
    { weight: 2, arbitrary: fc.constantFrom<Step>("reload -") },
  ),
  { maxLength: 7 },
);
// Every kind of result, slept through after one like it was closed.
const slept = Object.fromEntries(
  (["offline", "frozen", "closed"] as const).flatMap((nap) => {
    const twice = (act: Act, kind: Kind): [string, Step[]] => [
      `${kind} ${nap}`,
      [`${act} awake`, `read ${kind}`, `${act} ${nap}`],
    ];
    const flogging: [string, Step[]] = [
      `flogging ${nap}`,
      ["flog awake", "read flogging", `voyage ${nap}`, `flog ${nap}`],
    ];
    const captain: [string, Step[]] = [
      `captain ${nap}`,
      ["read captain", `voyage ${nap}`],
    ];
    return [
      captain,
      twice("convert", "ritual"),
      twice("search", "search"),
      flogging,
      twice("feed", "kraken"),
    ];
  }),
);
const cases: Record<string, Step[]> = {
  ...slept,
  "two to read": ["feed awake", "feed awake", "read kraken"],
  "two at once": ["feed_two awake", "read kraken"],
  "refused unread": ["feed awake", "refuse awake"],
  "searched unread": ["search awake", "spy awake"],
  "ritual unread": ["flog awake", "search awake", "feed awake", "arm awake"],
  "put away": ["convert awake", "inspect awake"],
  "called off": ["arm awake", "read ritual", "interrupt offline"],
  "stays closed": ["inspect awake", "read ritual", "reload -"],
  "reset unread": ["feed awake", "reset awake", "feed offline"],
  "reset closed": ["read captain", "reset awake", "reload -"],
};

// --- Model ------------------------------------------------------------------

type Result = { kind: Kind; label: string };
const COVER = ["ritual", "stash"];
/** The player closes whatever is left when the history is over. */
const REST = (["ritual", "search", "kraken"] as const)
  .flatMap((kind): Step[] => [`read ${kind}`, `read ${kind}`])
  .concat("read flogging", "read captain");

function walk(history: readonly Step[]) {
  const captain: Result = { kind: "captain", label: "captain" };
  let unread = [captain];
  let used: Partial<Record<string, number>> = {};
  const closed = new Set<Kind>();
  const reached = new Set<string>();
  // Whether the voyage still allows this action, which then uses it up.
  const allows = (what: string, times: number) => {
    const n = (used[what] ?? 0) + 1;
    if (n > times) return 0;
    used[what] = n;
    return n;
  };
  const shown = () => {
    const covered = unread.some((r) => COVER.includes(r.label));
    return KINDS.flatMap((kind) => {
      const first = unread.find((r) => r.kind === kind);
      return first && !(kind === "search" && covered) ? [first.label] : [];
    });
  };
  const looks = [shown()];
  for (const step of [...history, ...REST]) {
    const [act, how] = step.split(" ") as [Act | "read" | "reload", string];
    const add = (kind: Kind, label: string) => {
      if (kind === "kraken" && unread.some((r) => r.kind === kind))
        reached.add("two to read");
      if (closed.has(kind) && how !== "awake") reached.add(`${kind} ${how}`);
      unread.push({ kind, label });
    };
    const ritual = (label: string) => {
      if (unread.some((r) => r.kind === "ritual")) reached.add("put away");
      if (unread.some((r) => !["ritual", "captain"].includes(r.kind)))
        reached.add("ritual unread");
      if (label === "interrupted" && closed.has("ritual"))
        reached.add("called off");
      unread = unread.filter((r) => r.kind !== "ritual");
      add("ritual", label);
    };
    if (act === "read") {
      const first = unread.findIndex(
        (r) => r.kind === how && shown().includes(r.label),
      );
      if (first >= 0) {
        unread.splice(first, 1);
        closed.add(how as Kind);
      }
    }
    if (act === "reload" && closed.has("ritual")) reached.add("stays closed");
    if (act === "convert" && allows("convert", 3)) ritual("ritual");
    if (act === "interrupt" && (used.convert ?? 0) < 3) ritual("interrupted");
    if (act === "inspect" && allows("inspect", 1)) ritual("ritual");
    if (act === "arm" && allows("arm", 1)) ritual("stash");
    if (act === "search" || act === "spy") {
      const mine = unread.some((r) => r.kind === "search");
      // I ask from the dashboard, which my own open result covers.
      const busy = mine || unread.some((r) => COVER.includes(r.label));
      const n = act === "search" && busy ? 0 : allows("search", 2);
      if (n && act === "search") add("search", `search ${n}`);
      if (n && act === "spy" && mine) reached.add("searched unread");
    }
    if (act === "flog" && allows("flog", 1)) add("flogging", "flogging");
    if (act === "feed") {
      const n = allows("feed", 2);
      if (n) add("kraken", `kraken ${n}`);
    }
    if (act === "feed_two") {
      if (!used.feed) reached.add("two at once");
      for (let n = allows("feed", 2); n; n = allows("feed", 2))
        add("kraken", `kraken ${n}`);
    }
    if (act === "refuse" && (used.feed ?? 0) < 2)
      if (unread.some((r) => r.kind === "kraken"))
        reached.add("refused unread");
    if (act === "reset") {
      if (unread.some((r) => r.kind !== "captain")) reached.add("reset unread");
      if (closed.has("captain")) reached.add("reset closed");
      unread = unread.filter((r) => r.kind === "captain");
      used = {};
    }
    if (act === "voyage") {
      unread = [];
      used = {};
      add("captain", "captain");
    }
    looks.push(shown());
  }
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

const QUIZ = 31_000;
async function play(
  history: readonly Step[],
  observe: (checkpoint: string, value: unknown) => void,
) {
  await phone.withPhone([CODE], observe, async () => {
    const context = () => phone.at(CODE).context;
    const alive = () =>
      context()
        .players.filter((p) => !p.isEliminated && p.id !== ME)
        .map((p) => p.id);
    const everyone = async (message: phone.Message) => {
      for (const id of alive()) await tell(CODE, id, message);
    };
    // Whom each search and feeding of the voyage was about, in order.
    let about: Record<"search" | "kraken", string[]>;
    const target = (list: string[]) => {
      const leads = (id: string) =>
        context().assignments?.[id] === "CULT_LEADER";
      // Feeding the Cult Leader would end the voyage, and p0 is its host.
      const next = alive().find(
        (id) => id !== "p0" && !list.includes(id) && !leads(id),
      ) as string;
      return next;
    };
    const doze = async (nap: string) => {
      if (nap === "offline") await phone.drop();
      if (nap === "frozen") phone.freeze();
      if (nap === "closed") await phone.shut();
    };
    const wake = async (nap: string) => {
      if (nap === "offline") await phone.back();
      if (nap === "frozen") await phone.thaw();
      if (nap === "closed") await phone.load(window.location.pathname);
      await phone.pass(100);
    };
    const sleepThrough = async (nap: string, happen: () => Promise<void>) => {
      await doze(nap);
      await happen();
      await wake(nap);
    };
    // Whether the machine took the request, so that someone is asked.
    const asked = (state: string) =>
      JSON.stringify(phone.at(CODE).value).includes(state);
    const ritual = async (
      start: phone.Message,
      state: string,
      agree: () => Promise<void>,
      mine: string,
      nap: string,
    ) => {
      await tell(CODE, "p0", { ...start, initiatorId: "p0" });
      if (!asked(state)) return;
      await agree();
      await press(mine);
      await sleepThrough(nap, () => phone.pass(QUIZ));
    };
    const acts: Record<Act, (nap: string) => Promise<void>> = {
      convert: (nap) =>
        ritual(
          { type: "START_CONVERSION" },
          "conversion",
          () => everyone({ type: "RESPOND_CONVERSION", accept: true }),
          "Accepted",
          nap,
        ),
      interrupt: (nap) =>
        sleepThrough(nap, async () => {
          await tell(CODE, "p0", {
            type: "START_CONVERSION",
            initiatorId: "p0",
          });
          await tell(CODE, "p0", { type: "RESPOND_CONVERSION", accept: false });
        }),
      inspect: (nap) =>
        ritual(
          { type: "START_CULT_CABIN_SEARCH" },
          "cultCabinSearch",
          async () => {
            const posts = ["CAPTAIN", "NAVIGATOR", "LIEUTENANT"];
            for (const [i, id] of alive().entries())
              await tell(CODE, id, {
                type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
                role: posts[i] ?? "CREW",
              });
          },
          "Crew Member",
          nap,
        ),
      arm: (nap) =>
        ritual(
          { type: "START_CULT_GUNS_STASH" },
          "gunsStash",
          () => everyone({ type: "CONFIRM_CULT_GUNS_STASH_READY" }),
          "I'm Ready",
          nap,
        ),
      search: async (nap) => {
        if (
          !phone
            .shown("button")
            .some((b) => b.textContent?.trim() === "Cabin Search")
        )
          return;
        const id = target(about.search);
        about.search.push(id);
        await use((game) => void game.handleCabinSearch(id));
        await sleepThrough(nap, () =>
          tell(CODE, id, {
            type: "CABIN_SEARCH_RESPONSE",
            searcherId: ME,
            confirmed: true,
          }),
        );
      },
      spy: (nap) =>
        sleepThrough(nap, async () => {
          const id = target(about.search);
          await tell(CODE, "p0", {
            type: "CABIN_SEARCH_REQUEST",
            targetPlayerId: id,
          });
          if (!asked("cabinSearchAction")) return;
          about.search.push(id);
          await tell(CODE, id, {
            type: "CABIN_SEARCH_RESPONSE",
            searcherId: "p0",
            confirmed: true,
          });
        }),
      flog: (nap) =>
        sleepThrough(nap, async () => {
          const id = target([]);
          await tell(CODE, "p0", {
            type: "FLOGGING_REQUEST",
            targetPlayerId: id,
          });
          await tell(CODE, id, {
            type: "FLOGGING_CONFIRMATION_RESPONSE",
            hostId: "p0",
            confirmed: true,
          });
        }),
      feed: (nap) => sleepThrough(nap, () => feed(true)),
      feed_two: (nap) =>
        sleepThrough(nap, () =>
          phone.atOnce(async () => {
            await feed(true);
            await feed(true);
          }),
        ),
      refuse: (nap) => sleepThrough(nap, () => feed(false)),
      reset: (nap) =>
        sleepThrough(nap, async () => {
          await tell(CODE, "p0", { type: "RESET_GAME" });
          about = { search: [], kraken: [] };
        }),
      voyage: (nap) =>
        sleepThrough(nap, async () => {
          await tell(CODE, "p0", { type: "BACK_TO_LOBBY" });
          await tell(CODE, "p0", { type: "START_GAME" });
          about = { search: [], kraken: [] };
        }),
    };
    const feed = async (accepts: boolean) => {
      const id = target(about.kraken);
      await tell(CODE, "p0", {
        type: "FEED_THE_KRAKEN_REQUEST",
        targetPlayerId: id,
      });
      if (!asked("feedTheKraken")) return;
      if (accepts) about.kraken.push(id);
      await tell(CODE, id, {
        type: "FEED_THE_KRAKEN_RESPONSE",
        captainId: "p0",
        confirmed: accepts,
      });
    };

    // Each window by the words on it. Whose cabin was searched stays hidden
    // until the player taps the card, so the page's own data names it.
    const see = (): Partial<Record<Kind, string>> => {
      const texts = phone.texts();
      const says = (text: string) => texts.includes(text);
      const fed = texts
        .map((x) => /^Player (p\d) was not the Cult Leader$/.exec(x)?.[1])
        .find((id) => id !== undefined);
      const nth = (kind: "search" | "kraken", id: string | undefined) =>
        `${kind} ${about[kind].indexOf(id as string) + 1}`;
      return {
        ...(says("First Captain Appointed!") && { captain: "captain" }),
        ...(says("Ritual Complete") && {
          ritual: says("Guns Distribution") ? "stash" : "ritual",
        }),
        ...(says("The ritual was interrupted!") && { ritual: "interrupted" }),
        ...(says("Cabin Searched") && {
          search: nth("search", phone.mine().cabinSearchResult?.targetPlayerId),
        }),
        ...(says("Flogging Result") && { flogging: "flogging" }),
        ...(says("Fed to the Kraken") && { kraken: nth("kraken", fed) }),
      };
    };
    const close: Record<Kind, () => Promise<void>> = {
      captain: () => press("To the Voyage!"),
      ritual: () =>
        see().ritual === "interrupted"
          ? press("Done", "The ritual was interrupted!")
          : press("Return to Ship"),
      search: async () => {
        await press("Done", "Cabin Searched");
        await press("Confirm");
      },
      flogging: () => press("Done", "Flogging Result"),
      kraken: () => press("Done", "Fed to the Kraken"),
    };
    const look = () => {
      const seen = see();
      observe(
        "shown",
        KINDS.flatMap((kind) => seen[kind] ?? []),
      );
    };

    about = { search: [], kraken: [] };
    await phone.scan(CODE);
    await tell(CODE, "p0", { type: "START_GAME" });
    look();
    for (const step of [...history, ...REST]) {
      const [act, how] = step.split(" ");
      if (act === "reload") await phone.load(window.location.pathname);
      else if (act === "read") {
        if (see()[how as Kind]) await close[how as Kind]();
      } else await acts[act as Act](how);
      look();
    }
  });
}

// --- Laws -------------------------------------------------------------------

oracleProperty<Step[], string[][]>({
  id: "results-until-closed",
  owns: ["app/hooks/useUnread.ts"],
  law: {
    statement:
      "For every finished result, and each voyage's First Captain, the phone shows it until the player closes that one, even if it slept through it; starting a new ritual puts away earlier ritual results.",
    authority: `${by}2026-12-24: closing one result window never hides another, also after a reload. ${by}2026-12-25: a phone shows every finished result, and each voyage's First Captain, until its player closes that one, even if it slept through it; a new ritual puts away earlier ritual results.`,
    limits:
      "One tab, and a player who stays in the game. Two results of one kind are shown one after the other, the oldest first.",
  },
  histories: {
    arbitrary: steps,
    runs: 25,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([name, value]) => ({
      name,
      enters: [name],
      build: (): Step[] => value,
    })),
  },
  model: (history) => walk(history).looks,
  reached: (history) => walk(history).reached,
  driver: play,
  check: (_, trace, expected) =>
    check("results-until-closed", trace, "shown", expected),
  calibrations: calibration("results-until-closed", "put away", "shown", []),
});

oracleProperty<string, boolean>({
  id: "page-without-browser",
  owns: ["app/hooks/useUnread.ts"],
  law: {
    statement:
      "For every phone, the page renders where there is no browser, as it does first on the server.",
    authority: `app/hooks/useUnread.ts: "The server renders the page too, and has no storage."`,
    limits: "The provider alone, without a page in it.",
  },
  histories: {
    enumerated: ["no browser"],
    states: ["no browser"],
    measured: [],
  },
  label: (where) => where,
  reached: (where) => [where],
  model: () => true,
  driver(_, observe) {
    try {
      vi.stubGlobal("window", undefined);
      vi.stubGlobal("localStorage", undefined);
      observe("renders", renderToString(createElement(GameProvider)) === "");
    } catch (error) {
      observe("error", String(error));
    } finally {
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) =>
    check("page-without-browser", trace, "renders", [expected]),
  calibrations: [
    {
      name: "a page that does not render",
      law: "page-without-browser",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "error", value: "window is not defined" }],
    },
  ],
});
