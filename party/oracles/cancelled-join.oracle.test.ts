/**
 * This oracle owns what Cancel does on a phone that is still connecting to a
 * lobby: the phone goes home, and the lobby never gets its player.
 *
 * ```ts
 * joinLobby("AAAAAA"); press("Cancel") // → home, and no seat in AAAAAA
 * networkComesBack() // → still home, still no seat
 * joinLobby("AAAAAA") // → a seat, because the player asked again
 * ```
 *
 * What is there to cancel? More than the page: the phone remembers the lobby
 * and keeps trying, so it used to pull its player back in once the network
 * returned. And on a slow network the request to join may be on its way
 * already, where nobody can stop it; it has to be taken back.
 *
 * For every Cancel while connecting, the phone stays out of that lobby and
 * takes no seat until its player joins again. Decision by Tuomas Ukkola
 * (GitHub toumas), 2026-12-26.
 *
 * The model is the player's last word: out after Cancel, in after joining
 * again. The driver joins, creates or comes back to a lobby on the app's own
 * pages, with the network up or down, cancels at any millisecond before the
 * lobby appears, and then lets the network return, time pass and the app be
 * opened again. It reads the page, the lobby the phone remembers and the seat
 * the real server has.
 *
 * Limits: a phone that comes back to a seat it had keeps that seat, offline.
 * The Cancel of a lobby the phone has already reached is Abandon Ship.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, press } = phone;
const CODE = "AAAAAA";
const LAW = "cancelled-join";

// --- Histories --------------------------------------------------------------

const AFTER = ["back", "reopen", "wait"] as const;
interface History {
  how:
    | "join"
    | "create"
    | "return"
    | "voyage"
    | "renamed"
    | "retry"
    | "reload"
    | "stranded";
  /** Whether the phone has a network. */
  up: boolean;
  /** What the phone sends on that connection arrives late. */
  slow: boolean;
  /** Milliseconds from the join to Cancel. A lobby appears after 20. */
  cancel: number;
  after: (typeof AFTER)[number][];
  again: boolean;
}
const arbitrary: fc.Arbitrary<History> = fc.record({
  // A retry: the first request arrived, but the network took its answer. A
  // reload: a lobby created offline, and asked for once the page is back.
  // Stranded: a retry whose Cancel comes before the network is back.
  // Voyage: a return, by a player who asked for the seat they had on a voyage
  // under another name, which it does not take. Renamed: a return, by a player
  // whose new name was lost on its way to the table.
  how: fc.constantFrom(
    "join",
    "create",
    "return",
    "voyage",
    "renamed",
    "retry",
    "reload",
    "stranded",
  ),
  up: fc.boolean(),
  slow: fc.boolean(),
  cancel: fc.integer({ min: 0, max: 15 }),
  after: fc.array(fc.constantFrom(...AFTER), { maxLength: 3 }),
  again: fc.boolean(),
});
const plain: History = {
  how: "join",
  up: true,
  slow: false,
  cancel: 3,
  after: ["back"],
  again: false,
};
const cases: Record<string, History> = {
  "join on its way": { ...plain, cancel: 12 },
  "slow join": { ...plain, slow: true, cancel: 12 },
  "create on its way": { ...plain, how: "create", cancel: 12 },
  "not yet open": plain,
  "join offline": { ...plain, up: false },
  "create offline": { ...plain, how: "create", up: false },
  "return offline": { ...plain, how: "return", up: false },
  "return on its way": { ...plain, how: "return" },
  "voyage offline": { ...plain, how: "voyage", up: false },
  "voyage, joined again": {
    ...plain,
    how: "voyage",
    up: false,
    again: true,
  },
  "voyage on its way": { ...plain, how: "voyage" },
  "renamed offline": { ...plain, how: "renamed", up: false },
  "renamed on its way": { ...plain, how: "renamed" },
  "renamed, joined again": {
    ...plain,
    how: "renamed",
    up: false,
    again: true,
  },
  "retry on its way": { ...plain, how: "retry" },
  "reload on its way": { ...plain, how: "reload" },
  stranded: { ...plain, how: "stranded" },
  "stranded, reopened": {
    ...plain,
    how: "stranded",
    after: ["reopen", "back"],
  },
  reopened: { ...plain, up: false, after: ["back", "reopen"] },
  "joined again": { ...plain, up: false, again: true },
};

// --- Model ------------------------------------------------------------------

interface Look {
  page: string;
  remembers: boolean;
  /** Online at the table, present but offline, or not there at all. */
  seat: "online" | "offline" | null;
}
const isReturn = ({ how }: History) =>
  how === "return" || how === "voyage" || how === "renamed";
function model(h: History): Look[] {
  const out: Look = {
    page: "/en/",
    remembers: false,
    seat: isReturn(h) ? "offline" : null,
  };
  // The seat it got before the network went is given up once it is back.
  let stranded = h.how === "stranded";
  const looks = [null, ...h.after].map((what): Look => {
    if (what === "back") stranded = false;
    return stranded ? { ...out, seat: "offline" } : out;
  });
  if (h.again)
    looks.push({
      page: h.how === "voyage" ? "/en/game" : "/en/lobby",
      remembers: true,
      seat: "online",
    });
  return looks;
}
function reached(h: History) {
  const { how, up, slow, cancel, after, again } = h;
  if (how === "retry" || how === "reload") return [`${how} on its way`];
  if (how === "stranded") {
    const [first, second] = after;
    return [
      ...(first === "back" ? ["stranded"] : []),
      ...(first === "reopen" && second === "back"
        ? ["stranded, reopened"]
        : []),
    ];
  }
  if (isReturn(h) && up) return [`${how} on its way`];
  const offline = !up;
  const returns = after.includes("back");
  if (!offline)
    return [
      ...(cancel > 10 ? [`${how} on its way`] : []),
      ...(cancel > 10 && slow && how === "join" ? ["slow join"] : []),
      ...(cancel < 10 ? ["not yet open"] : []),
    ];
  return [
    ...(returns ? [`${how} offline`] : []),
    ...(returns && after.includes("reopen") ? ["reopened"] : []),
    ...(again ? ["joined again"] : []),
    ...(again && isReturn(h) && how !== "return"
      ? [`${how}, joined again`]
      : []),
  ];
}

// --- Driver -----------------------------------------------------------------

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([CODE], observe, async () => {
    if (isReturn(h)) {
      await phone.scan(CODE);
      if (h.how === "voyage") {
        await phone.tell(CODE, "p0", { type: "START_GAME" });
        localStorage.setItem("kraken_player_name", "Nora");
        await phone.scan(CODE);
      }
      if (h.how === "renamed") {
        await press("Edit Identity");
        await phone.type("#display-name", "Nora");
        phone.mute();
        await press("Save Profile");
      }
      await phone.drop();
      if (h.up) {
        // Opened again with a network, and the lobby not there yet.
        await phone.load("/en/lobby");
        await phone.reach();
      } else await phone.load("/en/lobby");
    } else {
      await phone.load(
        `/en/identify?next=${h.how === "create" ? "create" : `join&code=${CODE}`}`,
      );
      const stranded = h.how === "stranded";
      const retry = h.how === "retry" || stranded;
      const reload = h.how === "reload";
      if (reload || (!h.up && !retry)) await phone.drop();
      if (h.slow && h.up && !retry && !reload) phone.slowNext();
      await press("Save Profile", undefined, 0);
      await phone.pass(retry ? 16 : h.cancel);
      if (retry || reload) {
        if (retry) await phone.drop();
        else await phone.load("/en/lobby");
        if (!stranded) await phone.reach();
      }
    }
    const code = localStorage.getItem("kraken_lobby_code") as string;
    await press("Cancel", undefined, 0);
    await phone.pass(250);
    const look = (where: string) => {
      const seat = phone.at(where).context.players.find((p) => p.id === ME);
      observe("phone", {
        page: window.location.pathname,
        remembers: localStorage.getItem("kraken_lobby_code") !== null,
        seat: seat ? (seat.isOnline ? "online" : "offline") : null,
      });
    };
    look(code);
    for (const what of h.after) {
      if (what === "back") await phone.back();
      if (what === "wait") await phone.pass(30_000);
      if (what === "reopen") await phone.load("/en/");
      look(code);
    }
    if (h.again) {
      await phone.back();
      await phone.scan(CODE);
      look(CODE);
    }
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Look[]>({
  id: LAW,
  owns: ["app/context/seat.ts"],
  law: {
    statement:
      "For every Cancel while connecting, the phone stays out of that lobby and takes no seat until its player joins again.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: Cancel while connecting keeps the phone out of that lobby, and without a seat, until its player joins again.",
    limits:
      "One tab. A phone that comes back to a seat it had keeps that seat, offline.",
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
  model,
  reached,
  driver,
  check: (_, trace, expected) => check(LAW, trace, "phone", expected),
  calibrations: calibration(LAW, "not yet open", "phone", {
    page: "/en/lobby",
    remembers: true,
    seat: "online",
  }),
});
