/**
 * This oracle owns whom the phone names: the player each result window is
 * about, and the crew on the player's own role card, from the deal until the
 * voyage ends.
 *
 * ```ts
 * fed("p3"); leaves("p3") // → "Player p3 was not the Cult Leader", with p3's picture
 * gives("p3", 3); leaves("p3") // → "Player p3: 3 guns"
 * card("PIRATE"); leaves("p2") // → the Pirate Crew still has p2
 * resetGame() // → p2 is still a fellow Pirate, gone or not
 * ```
 *
 * Who still remembers a player who has walked out? Not the crew list: a
 * leave empties the seat at once. But a player who was just fed to the Kraken
 * has the best reason of all to go, and the others have yet to read whose
 * end it was. A Pirate whose only mate has left is told "No other pirates".
 *
 * For every result and role card, the players it is about stay named until
 * the voyage ends, even after they leave. Decision by Tuomas Ukkola (GitHub
 * toumas), 2026-12-27.
 *
 * The model keeps the deal, who has been converted, and the results that the
 * player has not closed. Leaving changes none of them. The results that show
 * a name are the First Captain, a flogging, a feeding, a Guns Stash (who got
 * how many, or that nobody did when no Cult Leader was there to give them)
 * and a conversion, which names the convert to the Cult Leader and the leader
 * to the convert, and a Captain's Cabin Search, which names the player whose
 * card was found; the role card names a Pirate's mates as dealt, the Cult Leader's
 * converts, and a convert's leader. The driver plays a voyage on the real server and the app's own
 * page. After every step it reads the names and pictures off each window,
 * and opens the role card. A ritual's result it reads as it opens, and again
 * once somebody has left meanwhile.
 *
 * Limits: feeding the Cult Leader ends the game with a window that names
 * nobody, and is not played.
 * The list of the crew shows who is aboard, not who has left. Names and
 * pictures stay as they were when the voyage began.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, OTHERS, press, tell, use } = phone;
const LAW = "crew-names";
const CODE = "AAAAAA";
const EVERYONE = [...OTHERS, ME];
const LEADER = "p4";

// --- Histories --------------------------------------------------------------

const other = fc.constantFrom<string>("p0", "p1", "p2", "p3", "p4");
const gunner = fc.constantFrom<string>("p0", "p1", "p2", "p3", "p4", ME);
const act = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({ k: fc.constant("leave" as const), who: other }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      k: fc.constantFrom("feed" as const, "flog" as const),
      who: other,
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      k: fc.constant("convert" as const),
      who: fc.constantFrom<string>("p0", "p1", "p2", "p3", "p4", ME),
      /** Who leaves while the result is open. */
      leaver: fc.option(other),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      k: fc.constant("guns" as const),
      /** Who gets each of the three guns. */
      to: fc.tuple(gunner, gunner, gunner),
      leaver: fc.option(other),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      k: fc.constant("search" as const),
      who: other,
      /** Who leaves, and whether before I look at the card or as I do. */
      leaver: fc.option(other),
      early: fc.boolean(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      k: fc.constant("read" as const),
      what: fc.constantFrom<string>("captain", "flogging", "feeding"),
    }),
  },
  fc.record({ k: fc.constantFrom("reset" as const, "again" as const) }),
  fc.record({ k: fc.constant("reload" as const) }),
);
type Act = typeof act extends fc.Arbitrary<infer T> ? T : never;
type Mine = "SAILOR" | "PIRATE" | "CULT_LEADER" | "CULTIST";
type History = {
  mine: Mine;
  /** No player but me, if I am one, is a Pirate. */
  alone: boolean;
  captain: string;
  acts: Act[];
};
const arbitrary: fc.Arbitrary<History> = fc.record({
  mine: fc.constantFrom("SAILOR", "PIRATE", "CULT_LEADER", "CULTIST"),
  alone: fc.boolean(),
  captain: fc.constantFrom("p0", "p1", "p2", "p3", "p4", ME),
  acts: fc.array(act, { maxLength: 7, size: "max" }),
});

const leave = (who: string): Act => ({ k: "leave", who });
const feed = (who: string): Act => ({ k: "feed", who });
const flog = (who: string): Act => ({ k: "flog", who });
const convert = (who: string, leaver: string | null = null): Act => ({
  k: "convert",
  who,
  leaver,
});
const guns = (
  to: [string, string, string],
  leaver: string | null = null,
): Act => ({ k: "guns", to, leaver });
const search = (
  who: string,
  leaver: string | null = null,
  early = false,
): Act => ({ k: "search", who, leaver, early });
const read = (what: string): Act => ({ k: "read", what });
const game = (mine: Mine, acts: Act[], captain = "p1", alone = false) => ({
  mine,
  alone,
  captain,
  acts,
});
const cases: Record<string, History> = {
  "captain left": game("SAILOR", [leave("p1")]),
  "fed one left": game("SAILOR", [feed("p2"), leave("p2")]),
  "flogged one left": game("SAILOR", [flog("p3"), leave("p3")]),
  "mate left": game("PIRATE", [leave("p2"), leave("p3")]),
  "no mates": game("PIRATE", [leave("p2")], "p1", true),
  "convert left": game("CULT_LEADER", [
    convert("p0"),
    convert("p2"),
    leave("p0"),
  ]),
  "no converts": game("CULT_LEADER", [leave("p0")]),
  "leader left": game("SAILOR", [convert(ME), leave(LEADER)]),
  "Cultist's leader left": game("CULTIST", [convert(ME), leave(LEADER)]),
  "Cultist knows nobody": game("CULTIST", [leave(LEADER)]),
  "left before the reset": game("PIRATE", [
    feed("p2"),
    leave("p2"),
    { k: "reset" },
  ]),
  "left and came back": game("PIRATE", [
    leave("p2"),
    { k: "again" },
    feed("p2"),
    leave("p2"),
  ]),
  "left and reloaded": game("SAILOR", [
    feed("p2"),
    leave("p2"),
    { k: "reload" },
  ]),
  "two left": game("SAILOR", [
    feed("p2"),
    feed("p3"),
    leave("p2"),
    leave("p3"),
    read("feeding"),
  ]),
};

Object.assign(cases, {
  "convert left at once": game("CULT_LEADER", [convert("p2", "p2")]),
  "leader left at once": game("SAILOR", [convert(ME, LEADER)]),
  "all guns left": game("SAILOR", [guns(["p1", "p1", "p1"], "p1")]),
  "some guns left": game("PIRATE", [guns(["p1", ME, "p2"], "p1")]),
  "searched one left at once": game("SAILOR", [search("p2", "p2")]),
  "searched one left before I looked": game("PIRATE", [
    search("p0"),
    search("p2", "p2", true),
  ]),
  "no guns": game("SAILOR", [leave(LEADER), guns(["p1", "p1", "p1"], "p1")]),
});

// --- Model ------------------------------------------------------------------

type Look = {
  captain: string[];
  flogging: string[];
  feeding: string[];
  /** What the ritual's or search's result says, before and after a leave. */
  ritual: string[][];
  /** The crew on my role card, or why nobody is there; null if it has none. */
  crew: string[] | string | null;
  /** What the card calls them, in the colour of their side. */
  title: string | null;
};
/** What a conversion says to its convert, or to the Cult Leader. */
const outcome = (about: string, isLeader: boolean) =>
  [
    `Player ${about}`,
    ...(isLeader
      ? [
          "YOU HAVE BEEN CONVERTED!",
          "You are now a Cultist. Serve the Cult Leader.",
          "Your Leader",
        ]
      : ["CONVERSION SUCCESSFUL", "Has joined your ranks as a Cultist."]),
  ].sort();
function walk({ mine, alone, captain, acts }: History) {
  const dealt: Record<string, string> = {
    p0: "SAILOR",
    p1: "SAILOR",
    p2: alone ? "SAILOR" : "PIRATE",
    p3: alone ? "SAILOR" : "PIRATE",
    p4: mine === "CULT_LEADER" ? "SAILOR" : "CULT_LEADER",
    [ME]: mine,
  };
  const leader = mine === "CULT_LEADER" ? ME : LEADER;
  const steps: Act[] = [];
  const reached = new Set<string>();
  let aboard = new Set(EVERYONE);
  let out = new Set<string>();
  /** Whose card has been seen, so nobody converts them. */
  let known = new Set<string>();
  let converts: string[] = [];
  let unread = { captain: [captain], flogging: [], feeding: [] } as Record<
    string,
    string[]
  >;
  let isFlogged = false;
  let feeds = 0;
  let rituals = 0;
  let searches = 0;
  let isStashUsed = false;
  let ritual: string[][] = [];
  let isReset = false;
  let isAgain = false;
  const looks: Look[] = [];

  const look = () => {
    const mates = EVERYONE.filter((p) => p !== ME && dealt[p] === "PIRATE");
    const gone = (p: string) => !aboard.has(p);
    const crew = converts.includes(ME)
      ? [leader]
      : mine === "PIRATE"
        ? mates.length > 0
          ? mates
          : "No other pirates"
        : mine === "CULT_LEADER"
          ? converts.length > 0
            ? [...converts].sort()
            : "Converted cultists will appear here"
          : null;
    looks.push({
      captain: unread.captain.slice(0, 1),
      flogging: unread.flogging.slice(0, 1),
      feeding: unread.feeding.slice(0, 1),
      ritual,
      crew,
      title: crew
        ? mine === "PIRATE" && !converts.includes(ME)
          ? "red Pirate Crew"
          : mine === "CULT_LEADER"
            ? "purple Your Converts"
            : "purple Your Leader"
        : null,
    });
    if (unread.captain.some(gone)) reached.add("captain left");
    if (unread.feeding.some(gone)) reached.add("fed one left");
    if (unread.feeding.filter(gone).length > 1) reached.add("two left");
    if (unread.flogging.some(gone)) reached.add("flogged one left");
    if (Array.isArray(crew) && crew.some(gone)) {
      if (mine === "PIRATE") reached.add("mate left");
      if (mine === "PIRATE" && isReset) reached.add("left before the reset");
      if (mine === "CULT_LEADER") reached.add("convert left");
      if (mine === "SAILOR") reached.add("leader left");
      if (mine === "CULTIST") reached.add("Cultist's leader left");
      if (isAgain && unread.feeding.some(gone))
        reached.add("left and came back");
    }
    if (typeof crew === "string" && aboard.size < EVERYONE.length)
      reached.add(mine === "PIRATE" ? "no mates" : "no converts");
    if (crew === null && mine === "CULTIST" && gone(leader))
      reached.add("Cultist knows nobody");
  };

  const plays = (p: string) => aboard.has(p) && !out.has(p);
  // Two others stay, so that one of them can always ask for something.
  const mayLeave = (who: string) =>
    aboard.has(who) && OTHERS.filter((p) => p !== who && plays(p)).length >= 2;
  /** The result stays as it opened, whoever leaves. */
  const finish = (says: string[], leaver: string | null) => {
    const goes = leaver !== null && mayLeave(leaver) ? leaver : null;
    if (goes) aboard.delete(goes);
    ritual = goes ? [says, says] : [says];
    return goes;
  };

  look();
  for (const a of acts) {
    ritual = [];
    if (a.k === "leave") {
      if (!mayLeave(a.who)) continue;
      aboard.delete(a.who);
    } else if (a.k === "feed" || a.k === "flog") {
      const asker = OTHERS.some((p) => p !== a.who && plays(p));
      if (!plays(a.who) || !asker) continue;
      if (a.k === "flog") {
        if (isFlogged) continue;
        isFlogged = true;
        known.add(a.who);
        unread.flogging.push(a.who);
      } else {
        const rest = OTHERS.filter((p) => p !== a.who && plays(p));
        if (feeds === 2 || a.who === leader || rest.length < 2) continue;
        feeds++;
        out.add(a.who);
        unread.feeding.push(a.who);
      }
    } else if (a.k === "convert") {
      // The leader picks a player in the game who is not theirs yet, and whom
      // no card has shown to be of another crew.
      if (rituals === 3 || !plays(leader) || !plays(a.who)) continue;
      if (a.who === leader || known.has(a.who) || converts.includes(a.who))
        continue;
      rituals++;
      converts.push(a.who);
      const about = mine === "CULT_LEADER" ? a.who : a.who === ME && leader;
      const leaver = finish(
        about ? outcome(about, about === leader) : [],
        a.leaver,
      );
      if (leaver && leaver === about)
        reached.add(
          about === leader ? "leader left at once" : "convert left at once",
        );
      steps.push({ ...a, leaver });
      look();
      continue;
    } else if (a.k === "search") {
      if (searches === 2 || !plays(a.who)) continue;
      searches++;
      // No card makes a Cultist of a player whose cabin was searched.
      known.add(a.who);
      const says = [`You found Player ${a.who}'s loyalty card!`];
      const leaver = finish(says, a.leaver);
      if (a.early) ritual = [says];
      if (leaver === a.who)
        reached.add(
          a.early
            ? "searched one left before I looked"
            : "searched one left at once",
        );
      steps.push({ ...a, leaver });
      look();
      continue;
    } else if (a.k === "guns") {
      if (isStashUsed || !a.to.every(plays)) continue;
      isStashUsed = true;
      const isLed = aboard.has(leader);
      const count = (p: string) => a.to.filter((x) => x === p).length;
      const given = [...new Set(a.to)].flatMap((p) => [
        `Player ${p}`,
        `Player ${p}: ${count(p)} ${count(p) === 1 ? "gun" : "guns"}`,
      ]);
      const nobody = ["Nobody received any guns from the stash."];
      const leaver = finish(
        ["🔫", "Guns Distribution", ...(isLed ? given : nobody)].sort(),
        a.leaver,
      );
      if (!isLed) reached.add("no guns");
      else if (leaver && count(leaver) > 0)
        reached.add(count(leaver) === 3 ? "all guns left" : "some guns left");
      steps.push({ ...a, leaver });
      look();
      continue;
    } else if (a.k === "read") {
      if (unread[a.what].length === 0) continue;
      unread[a.what].shift();
    } else if (a.k === "reload") {
      if (unread.feeding.some((p) => !aboard.has(p)))
        reached.add("left and reloaded");
    } else {
      // A reset undoes everything but the deal and who has left.
      const isEnd = a.k === "again";
      if (isEnd) {
        isAgain = aboard.size < EVERYONE.length;
        aboard = new Set(EVERYONE);
      }
      isReset = !isEnd;
      unread = {
        captain: isEnd ? [captain] : unread.captain,
        flogging: [],
        feeding: [],
      };
      out = new Set();
      known = new Set();
      converts = [];
      feeds = rituals = searches = 0;
      isFlogged = false;
      isStashUsed = false;
    }
    steps.push(a);
    look();
  }
  return { dealt, leader, steps, looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

const QUIZ = 31_000;
const TITLES = {
  captain: "First Captain Appointed!",
  flogging: "Flogging Result",
  feeding: "Fed to the Kraken",
};
const NAME = /^Player (p\d)$/;

function driver(h: History, observe: (c: string, v: unknown) => void) {
  const { dealt, leader, steps } = walk(h);
  return phone.withPhone([CODE], observe, async () => {
    const table = () => phone.at(CODE).context;
    const plays = (p: string) =>
      table().players.some((x) => x.id === p && !x.isEliminated);
    const others = () => OTHERS.filter(plays);
    /** What the host does, whoever that is by now. */
    const host = async (message: phone.Message) => {
      const by = table().players.find((p) => p.isHost)?.id as string;
      await tell(CODE, by, message);
    };
    const start = async () => {
      await host({ type: "SET_ROLE_DISTRIBUTION_MODE", mode: "manual" });
      const counts = { SAILOR: 0, PIRATE: 0, CULT_LEADER: 0, CULTIST: 0 };
      for (const p of EVERYONE) counts[dealt[p] as Mine]++;
      await host({ type: "SET_ROLE_COUNTS", counts });
      await host({ type: "START_GAME" });
      await use((g) => void g.selectRole(h.mine));
      await use((g) => void g.confirmRole());
      for (const role of OTHERS) {
        await tell(CODE, role, { type: "SELECT_ROLE", role: dealt[role] });
        // The last pick deals, and draws the Captain among the seats.
        const seats = table().players.map((p) => p.id);
        const draw = vi.mocked(Math.random).getMockImplementation();
        vi.mocked(Math.random).mockImplementation(
          () => (seats.indexOf(h.captain) + 0.5) / seats.length,
        );
        await tell(CODE, role, { type: "CONFIRM_ROLE" });
        vi.mocked(Math.random).mockImplementation(draw as () => number);
      }
    };
    /** The players named in the window with this title, each with a picture. */
    const named = (title: string) => {
      const heading = phone.shown("h2").find((e) => e.textContent === title);
      const box = heading?.closest(".fixed");
      if (!box) return [];
      const mine = (text: string) => (text === phone.MY_NAME ? ME : null);
      const names = [...box.querySelectorAll("*")]
        .filter((e) => !e.children.length)
        .map((e) => e.textContent ?? "")
        .flatMap((x) => NAME.exec(x)?.[1] ?? mine(x) ?? []);
      const says = title !== TITLES.feeding || names[0] === undefined;
      const line = `Player ${names[0]} was not the Cult Leader`;
      return (names.length > 0 ? names : ["nobody"])
        .concat(box.querySelector("img") ? [] : ["no picture"])
        .concat(says || box.textContent?.includes(line) ? [] : ["no line"]);
    };
    const card = async () => {
      const button = phone
        .shown("button")
        .find((b) => b.textContent?.includes("Tap 5 times"));
      for (let i = 0; i < 5; i++) await phone.tap(button as Element, 0);
      const crew = phone.shown('[data-testid="role-team-info"]').pop();
      const names = [...(crew?.querySelectorAll("span") ?? [])].map(
        (e) => NAME.exec(e.textContent ?? "")?.[1] ?? `${e.textContent}`,
      );
      const pictures = crew?.querySelectorAll("img").length;
      const none = crew?.querySelector("p")?.textContent;
      // It closes by itself.
      await phone.pass(6000);
      if (!crew) return { crew: null, title: null };
      const heading = crew.querySelector("h3") as Element;
      // The heading, each picture's ring and each name have the side's colour.
      const painted = [
        heading,
        ...crew.querySelectorAll('[class*="ring-2"], span'),
      ].map((e) => /(?:text|ring)-(red|purple)-/.exec(e.className)?.[1]);
      const color =
        painted.length === 1 + 2 * names.length && new Set(painted).size === 1
          ? painted[0]
          : "torn";
      return {
        crew:
          names.length === 0
            ? (none ?? "nobody")
            : pictures === names.length && !none
              ? names.sort()
              : "torn",
        title: `${color} ${heading.textContent}`,
      };
    };
    let ritual: string[][] = [];
    /** All that the ritual's result says of players, in any order. */
    const says = () => {
      const heading = phone
        .shown("h1")
        .find((e) => e.textContent === "Ritual Complete");
      const box = heading?.parentElement?.parentElement;
      if (!box) return ["no result"];
      const card = [...box.children].find(
        (e) =>
          e.querySelector("img") || /Guns|convert/i.test(`${e.textContent}`),
      );
      if (!card) return [];
      const words = [...card.querySelectorAll("*")]
        .filter((e) => !e.children.length && e.textContent)
        .map((e) => `${e.textContent}`.replace(phone.MY_NAME, `Player ${ME}`));
      const names = words.filter((x) => x.startsWith("Player ")).length;
      const hasAll = card.querySelectorAll("img").length === names;
      return words
        .map((x, i) => (/^\d guns?$/.test(x) ? `${words[i - 1]}: ${x}` : x))
        .sort()
        .concat(hasAll ? [] : ["no picture"]);
    };
    /** The quiz ends, and somebody may leave before I close its result. */
    const finish = async (leaver: string | null) => {
      await phone.pass(QUIZ);
      ritual = [says()];
      if (leaver) {
        await tell(CODE, leaver, { type: "LEAVE_LOBBY" });
        ritual.push(says());
      }
      await press("Return to Ship");
    };
    /** Opens the searched player's card, and reads whom it says it is of. */
    const openSearched = async () => {
      const button = phone
        .shown("button")
        .filter((b) => b.textContent?.startsWith("Tap 5 times"))
        .pop();
      for (let i = 0; i < 5; i++) await phone.tap(button as Element, 0);
    };
    const searched = () => {
      const text = phone.shown('[data-testid="role-description"]').pop();
      const picture = text?.parentElement?.querySelector("img");
      return [text?.textContent ?? "no card"].concat(
        picture ? [] : ["no picture"],
      );
    };
    const look = async () => {
      observe("named", {
        captain: named(TITLES.captain),
        flogging: named(TITLES.flogging),
        feeding: named(TITLES.feeding),
        ritual,
        ...(await card()),
      });
      ritual = [];
    };
    const ask = async (type: string, answer: string, who: string) => {
      const by = others().find((p) => p !== who) as string;
      await tell(CODE, by, { type, targetPlayerId: who });
      await tell(CODE, who, { type: answer, confirmed: true });
    };

    await phone.scan(CODE);
    await start();
    await look();
    for (const a of steps) {
      if (a.k === "leave") await tell(CODE, a.who, { type: "LEAVE_LOBBY" });
      else if (a.k === "feed")
        await ask("FEED_THE_KRAKEN_REQUEST", "FEED_THE_KRAKEN_RESPONSE", a.who);
      else if (a.k === "flog")
        await ask("FLOGGING_REQUEST", "FLOGGING_CONFIRMATION_RESPONSE", a.who);
      else if (a.k === "convert") {
        await use((g) => void g.handleStartConversion());
        for (const p of others())
          await tell(CODE, p, { type: "RESPOND_CONVERSION", accept: true });
        await use((g) => void g.handleRespondConversion(true));
        if (leader === ME)
          await use((g) => void g.submitConversionAction("PICK_PLAYER", a.who));
        else
          await tell(CODE, leader, {
            type: "SUBMIT_CONVERSION_ACTION",
            action: "PICK_PLAYER",
            targetId: a.who,
          });
        await finish(a.leaver);
      } else if (a.k === "search") {
        await use((g) => void g.handleCabinSearch(a.who));
        await tell(CODE, a.who, {
          type: "CABIN_SEARCH_RESPONSE",
          confirmed: true,
        });
        const go = async () => {
          if (a.leaver) await tell(CODE, a.leaver, { type: "LEAVE_LOBBY" });
        };
        if (a.early) await go();
        await openSearched();
        ritual = [searched()];
        if (!a.early && a.leaver) {
          await go();
          ritual.push(searched());
        }
        // The card closes by itself, and its window at a tap.
        await phone.pass(6000);
        await use((g) => g.cabinSearchResult?.close());
      } else if (a.k === "guns") {
        await use((g) => void g.startGunsStash());
        for (const p of others())
          await tell(CODE, p, { type: "CONFIRM_CULT_GUNS_STASH_READY" });
        await use((g) => void g.confirmGunsStashReady());
        // One who has had a gun taken back is left with none.
        const distribution: Record<string, number> = Object.fromEntries(
          [...others(), ME].map((p) => [p, 0]),
        );
        for (const p of a.to) distribution[p]++;
        if (leader === ME)
          await use((g) => void g.submitGunsStashDistribution(distribution));
        else if (plays(leader))
          await tell(CODE, leader, {
            type: "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION",
            distribution,
          });
        await finish(a.leaver);
      } else if (a.k === "read") {
        if (a.what === "captain") await press("To the Voyage!");
        else await press("Done", TITLES[a.what as "flogging"]);
      } else if (a.k === "reload") await phone.load(window.location.pathname);
      else if (table().players.find((p) => p.isHost)?.id === ME)
        await use((g) =>
          a.k === "reset"
            ? void g.handleResetGame()
            : void g.handleBackToLobby(),
        );
      else
        await host({ type: a.k === "reset" ? "RESET_GAME" : "BACK_TO_LOBBY" });
      if (a.k === "again") {
        const seats = table().players.map((p) => p.id);
        for (const p of OTHERS.filter((x) => !seats.includes(x)))
          await tell(CODE, p, phone.enter("JOIN_LOBBY", p, `Player ${p}`));
        await start();
      }
      await look();
    }
  });
}

// --- Law --------------------------------------------------------------------

const statement =
  "For every result and role card, the players it is about stay named until the voyage ends, even after they leave.";
oracleProperty<History, Look[]>({
  id: LAW,
  owns: [
    "app/components/Converted.tsx",
    "app/components/FoundCard.tsx",
    "app/components/GunsGiven.tsx",
    "app/components/RoleTeam.tsx",
    "app/utils/crew.ts",
    "party/machine/gameMachine.ts#NO_VOYAGE",
    "party/machine/gameMachine.ts#walkOut",
  ],
  law: {
    statement,
    authority: `Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: ${statement}`,
    limits:
      "Six players dealt by hand, of whom at least two others stay. Feeding the Cult Leader shows a window that names nobody. The list of the crew shows who is aboard. Names and pictures stay as they were when the voyage began.",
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
  model: (h) => walk(h).looks,
  reached: (h) => walk(h).reached,
  driver,
  check: (_, trace, expected) => check(LAW, trace, "named", expected),
  calibrations: calibration(LAW, "mate left", "named", {
    captain: ["p1"],
    flogging: [],
    feeding: [],
    ritual: [],
    crew: "No other pirates",
    title: "red Pirate Crew",
  }),
});
