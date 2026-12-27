/**
 * This oracle owns what a phone with several tabs open keeps of its player's
 * lobby: the seat they have, and the lobby it brings them back to.
 *
 * ```ts
 * scan("AAAAAA"); sleep(); host("AAAAAA").removes(me); scan("BBBBBB"); firstTab.wakes(); reopen() // → back in BBBBBB
 * scan("AAAAAA"); scan("AAAAAA"); press("Abandon Ship"); otherTab.wakes() // → no seat in AAAAAA
 * ```
 *
 * Why are there several tabs at all? A phone's camera opens every scanned
 * code in a new one, and the old one lives on in the background, asleep or
 * not. All tabs share what the browser stores, so an old tab that lost its
 * own lobby used to make the phone forget the new one; and one that woke up
 * took back the seat its player had given up meanwhile.
 *
 * For every lobby a player joins, the phone remembers it until they leave it,
 * cancel or lose their seat there, whatever happens to an older lobby in
 * another tab. For every Leave, the seat stays gone until the player joins
 * that lobby again, even if another tab still had the lobby open. Decisions
 * by Tuomas Ukkola (GitHub toumas), 2026-12-27. That a join gives up the
 * seat in the other lobby is the one-lobby oracle's law; the tab that showed
 * it goes home.
 *
 * The model knows the player's seats and the lobby they joined last, and
 * which tab shows which lobby. The driver runs the app in real tabs on one
 * storage. A scan opens a tab; its join may be lost, or be cancelled before
 * the network is back. In any tab the player reloads or leaves, also on a
 * connection that has died, and may join again as soon as the network
 * returns. A tab sleeps without its connection, or with one that gathers
 * messages, and wakes. The hosts remove the player or set sail. After every
 * act the driver reads both tables, and at the end it wakes every tab and
 * opens the app in a new one.
 *
 * Limits: two lobbies, and up to nine acts. Nobody joins a voyage.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, press, tell } = phone;
const CODES = ["AAAAAA", "BBBBBB"];

// --- Histories --------------------------------------------------------------

const lobby = fc.constantFrom(0, 1);
const tab = fc.integer({ min: 0, max: 3 });
const act = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      k: fc.constant("scan" as const),
      lobby,
      join: fc.constantFrom(
        "arrives",
        "arrives",
        "is lost",
        "is cancelled",
        "is cancelled in one of two tabs",
      ),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      k: fc.constant("leave" as const),
      tab,
      how: fc.constantFrom(
        "at once",
        "at once",
        "lost",
        "lost, joins again",
        "lost, joins again late",
      ),
    }),
  },
  fc.record({ k: fc.constant("reload" as const), tab }),
  {
    weight: 2,
    arbitrary: fc.record({
      k: fc.constant("sleep" as const),
      tab,
      connected: fc.boolean(),
    }),
  },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("wake" as const), tab }) },
  {
    weight: 2,
    arbitrary: fc.record({ k: fc.constant("remove" as const), lobby }),
  },
  fc.record({ k: fc.constant("sail" as const), lobby }),
);
type Act = typeof act extends fc.Arbitrary<infer T> ? T : never;
type History = Act[];
const arbitrary = fc.array(act, { maxLength: 9, size: "max" });

type Of<K> = Extract<Act, { k: K }>;
const scan = (lobby: 0 | 1, join: Of<"scan">["join"] = "arrives"): Act => ({
  k: "scan",
  lobby,
  join,
});
const leave = (tab: number, how: Of<"leave">["how"] = "at once"): Act => ({
  k: "leave",
  tab,
  how,
});
const sleep = (tab: number, connected = false): Act => ({
  k: "sleep",
  tab,
  connected,
});
const wake = (tab: number): Act => ({ k: "wake", tab });
const cases: Record<string, History> = {
  moved: [scan(0), scan(1)],
  "moved from the sea": [scan(0), { k: "sail", lobby: 0 }, scan(1)],
  "moved while another slept": [scan(0), sleep(0), scan(1), wake(0)],
  "moved while another gathered": [scan(0), sleep(0, true), scan(1), wake(0)],
  "left the new": [scan(0), scan(1), leave(1)],
  "removed asleep": [
    scan(0),
    sleep(0),
    { k: "remove", lobby: 0 },
    scan(1),
    wake(0),
  ],
  "left while another slept": [scan(0), scan(0), sleep(0), leave(1), wake(0)],
  "left for another": [scan(0), scan(0), sleep(0), leave(1), scan(1), wake(0)],
  "joined again while another slept": [
    scan(0),
    scan(0),
    sleep(0, true),
    leave(1),
    scan(0),
    wake(0),
  ],
  "removed and back while another slept": [
    scan(0),
    sleep(0, true),
    { k: "remove", lobby: 0 },
    scan(0),
    wake(0),
  ],
  "join lost": [scan(0), scan(1, "is lost")],
  "join lost in the same": [scan(0), scan(0, "is lost")],
  cancelled: [scan(0), scan(1, "is cancelled")],
  "cancelled in one of two tabs": [scan(0, "is cancelled in one of two tabs")],
  "left the old after a cancel": [scan(0), scan(1, "is cancelled"), leave(0)],
  "leave lost, joined again late": [
    scan(0),
    leave(0, "lost, joins again late"),
  ],
  "woke in it again": [scan(0), scan(0), sleep(0), leave(1), scan(0), wake(0)],
  "leave lost": [scan(0), scan(0), leave(1, "lost")],
  "leave lost, joined again": [scan(0), leave(0, "lost, joins again")],
  "old reloaded": [scan(0), scan(1), { k: "reload", tab: 0 }],
};

// --- Model ------------------------------------------------------------------

interface Walk {
  /** The acts that a player or a host can do when their turn comes. */
  steps: Act[];
  seats: boolean[][];
  /** How often the player got a seat; unknown if a late Leave may miss one. */
  comings: number[] | null;
  /** Where the app takes the player who opens it. */
  home: { page: string; lobby: string | null };
  /** Each tab in a lobby is connected to it, and nothing else is connected. */
  connections: number;
  reached: string[];
}
function walk(acts: History): Walk {
  /** By tab: the lobby it shows, and whether it sleeps. */
  const tabs: {
    shows: number | null;
    slept: Set<string> | null;
    /** Asleep, it hears nothing, and sees on waking how things are then. */
    deaf?: boolean;
  }[] = [];
  const seated = [false, false];
  const atSea = [false, false];
  const comings = [0, 0];
  let isCounted = true;
  let last: number | null = null;
  const steps: Act[] = [];
  const seats: boolean[][] = [];
  const reached = new Set<string>();

  const sleepers = (note: string) => {
    for (const { slept } of tabs) slept?.add(note);
  };
  const lose = (at: number) => {
    seated[at] = false;
    if (last === at) last = null;
    for (const t of tabs)
      if (t.shows === at && !(t.slept && t.deaf)) t.shows = null;
  };
  const sit = (at: number) => {
    // Whoever joins a lobby gives up the other.
    if (seated[1 - at]) {
      reached.add(atSea[1 - at] ? "moved from the sea" : "moved");
      sleepers(`moved ${1 - at}`);
      lose(1 - at);
    }
    if (!seated[at]) comings[at]++;
    seated[at] = true;
    last = at;
  };
  const rouse = (t: (typeof tabs)[number]) => {
    if (t.shows !== null && !seated[t.shows]) t.shows = null;
    t.slept = null;
  };
  for (const a of acts) {
    if (a.k === "scan") {
      const at = a.lobby;
      if (atSea[at] && !seated[at]) continue;
      if (a.join !== "arrives" && a.join !== "is lost") {
        lose(at);
        last = null;
        tabs.push({ shows: null, slept: null });
        if (a.join === "is cancelled") reached.add("cancelled");
        else {
          tabs.push({ shows: null, slept: null });
          reached.add("cancelled in one of two tabs");
        }
      } else {
        if (
          a.join === "is lost" &&
          tabs.some((t) => !t.slept && t.shows !== null)
        )
          reached.add(
            tabs.some((t) => !t.slept && t.shows === at)
              ? "join lost in the same"
              : "join lost",
          );
        sit(at);
        tabs.push({ shows: at, slept: null });
        sleepers(`joined ${at}`);
      }
    } else if (a.k === "remove") {
      const at = a.lobby;
      if (atSea[at] || !seated[at]) continue;
      sleepers(`removed ${at}`);
      lose(at);
    } else if (a.k === "sail") {
      if (atSea[a.lobby]) continue;
      atSea[a.lobby] = true;
    } else {
      const t = tabs[a.tab];
      if (!t || (a.k === "wake") !== (t.slept !== null)) continue;
      if (a.k === "sleep") {
        t.slept = new Set([`${a.connected}`, `${t.shows}`]);
        t.deaf = !a.connected;
      } else if (a.k === "wake") {
        for (const at of [0, 1]) {
          if (!t.slept?.has(`${at}`)) continue;
          const was = (what: string) => t.slept?.has(`${what} ${at}`);
          if (was("moved") && last === 1 - at)
            reached.add(
              t.slept?.has("true")
                ? "moved while another gathered"
                : "moved while another slept",
            );
          if (was("removed") && last === 1 - at) reached.add("removed asleep");
          if (was("left"))
            reached.add(
              last === 1 - at ? "left for another" : "left while another slept",
            );
          if (last === at && was("left") && t.slept?.has("false"))
            reached.add("woke in it again");
          if (last === at && t.slept?.has("true")) {
            if (was("left")) reached.add("joined again while another slept");
            if (was("removed"))
              reached.add("removed and back while another slept");
          }
        }
        rouse(t);
      } else if (a.k === "reload") {
        if (t.shows === null && last !== null) reached.add("old reloaded");
        t.shows = last;
      } else {
        const at = t.shows;
        if (at === null) continue;
        const isAgain = a.how !== "at once" && a.how !== "lost";
        if (isAgain && atSea[at]) continue;
        if (
          a.how === "at once" &&
          steps.some((s) => s.k === "scan" && s.lobby !== at)
        )
          reached.add("left the new");
        if (
          a.how === "lost" &&
          tabs.some((o) => o !== t && !o.slept && o.shows === at)
        )
          reached.add("leave lost");
        if (last === null) reached.add("left the old after a cancel");
        // The network goes, for the sleeping tabs too.
        if (a.how !== "at once") for (const o of tabs) o.deaf = true;
        sleepers(`left ${at}`);
        lose(at);
        if (isAgain) {
          sit(at);
          tabs.push({ shows: at, slept: null });
          sleepers(`joined ${at}`);
          isCounted = false;
          reached.add(
            a.how === "lost, joins again"
              ? "leave lost, joined again"
              : "leave lost, joined again late",
          );
        }
      }
    }
    steps.push(a);
    seats.push([...seated]);
  }
  for (const t of tabs) if (t.slept) rouse(t);
  seats.push([...seated]);
  return {
    steps,
    seats,
    comings: isCounted ? comings : null,
    home: {
      page: last === null ? "/en/" : atSea[last] ? "/en/game" : "/en/lobby",
      lobby: last === null ? null : CODES[last],
    },
    connections: tabs.filter((t) => t.shows !== null).length,
    reached: [...reached],
  };
}

// --- Driver -----------------------------------------------------------------

function driver(h: History, observe: (c: string, v: unknown) => void) {
  const { steps, comings } = walk(h);
  return phone.withPhone(CODES, observe, async () => {
    const counts = CODES.map(phone.comings);
    const tabs: ReturnType<typeof phone.open>[] = [];
    const asleep = new Set<number>();
    const seats = () => observe("seats", CODES.map(phone.seated));
    const wakeUp = async (n: number) => {
      asleep.delete(n);
      await phone.wake(tabs[n]);
      await phone.back();
    };
    for (const a of steps) {
      if (a.k === "scan") {
        tabs.push(phone.open());
        await phone.scan(CODES[a.lobby], a.join !== "arrives");
        if (a.join !== "arrives") {
          // The older tabs still hear from their tables.
          for (const code of CODES)
            await tell(code, "p1", {
              type: "UPDATE_PROFILE",
              name: `Player ${tabs.length}`,
              photoUrl: null,
            });
          if (a.join === "is cancelled in one of two tabs") {
            const [one, two] = [tabs[tabs.length - 1], phone.open()];
            tabs.push(two);
            await phone.load("/en/");
            phone.look(one);
          }
          if (a.join !== "is lost") await press("Cancel");
          await phone.back();
        }
      } else if (a.k === "remove")
        await tell(CODES[a.lobby], "p0", {
          type: "KICK_PLAYER",
          targetPlayerId: ME,
        });
      else if (a.k === "sail")
        await tell(CODES[a.lobby], "p0", { type: "START_GAME" });
      else if (a.k === "wake") await wakeUp(a.tab);
      else if (a.k === "sleep") {
        // Only a tab in the background sleeps.
        phone.look(phone.open());
        asleep.add(a.tab);
        await phone.sleep(tabs[a.tab], a.connected);
      } else {
        phone.look(tabs[a.tab]);
        if (a.k === "reload") await phone.load(window.location.pathname);
        else {
          const code = phone.mine().lobby?.code as string;
          const isAtSea = window.location.pathname === "/en/game";
          if (isAtSea) await press("End Session?");
          if (a.how !== "at once") phone.mute();
          await press(isAtSea ? "Leave" : "Abandon Ship");
          if (a.how !== "at once") await phone.cut();
          if (a.how === "lost, joins again") {
            tabs.push(phone.open());
            phone.heal();
            await phone.scan(code);
          }
          if (a.how === "lost, joins again late") {
            tabs.push(phone.open());
            await phone.load(`/en/identify?next=join&code=${code}`);
            // The Leave is long on its way, and has just got there.
            phone.slowNext();
            await phone.reach();
            await phone.pass(220);
            await press("Save Profile");
          }
          if (a.how !== "at once") await phone.back();
        }
      }
      await phone.pass(100);
      seats();
    }
    for (const n of [...asleep]) await wakeUp(n);
    seats();
    observe("connections", phone.connections());
    observe("comings", comings && counts.map((count) => count()));
    phone.open();
    await phone.load("/en/");
    await phone.pass(100);
    observe("home", {
      page: window.location.pathname,
      lobby: phone.mine().lobby?.code ?? null,
    });
  });
}

// --- Laws -------------------------------------------------------------------

const decision = "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: ";
const limits = "Two lobbies, and up to nine acts. Nobody joins a voyage.";
for (const [id, statement, owed, calibrations] of [
  [
    "remembered",
    "For every lobby a player joins, the phone remembers it until they leave it, cancel or lose their seat there, whatever happens to an older lobby in another tab.",
    (w: Walk) => [["home", [w.home]]],
    calibration("remembered", "removed asleep", "home", {
      page: "/en/",
      lobby: null,
    }),
  ],
  [
    "stays-gone",
    "For every Leave, the seat stays gone until the player joins that lobby again, even if another tab still had the lobby open.",
    (w: Walk) => [
      ["seats", w.seats],
      ["comings", [w.comings]],
      ["connections", [w.connections]],
    ],
    calibration("stays-gone", "left while another slept", "seats", [
      true,
      false,
    ]),
  ],
] as const) {
  oracleProperty<History, Walk>({
    id,
    owns: ["app/context/seat.ts", "app/context/leaving.ts"],
    law: { statement, authority: `${decision}${statement}`, limits },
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
    model: walk,
    reached: (h) => walk(h).reached,
    driver,
    check: (_, trace, expected) => {
      const verdicts = owed(expected).map(([what, values]) =>
        check(id, trace, what as string, values),
      );
      return verdicts.find((v) => v.kind !== "pass") ?? verdicts[0];
    },
    calibrations,
  });
}
