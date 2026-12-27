/**
 * This oracle owns what becomes of a player's seat once they tap Leave: it
 * goes, also if the message is lost.
 *
 * ```ts
 * press("Abandon Ship") // → home, and no seat in the lobby
 * networkDies(); press("Abandon Ship"); networkComesBack() // → the same, a little later
 * networkDies(); press("Leave"); scan("BBBBBB") // → a seat in BBBBBB, and none in AAAAAA
 * ```
 *
 * Why is sending the message not enough? A phone learns late that its
 * connection has died, and until then whatever it sends is lost. It went home
 * all the same, and the table kept a player who was gone: nobody could start
 * without that host, and every ritual waited for them.
 *
 * For every Leave a player taps, they lose their seat as soon as their phone
 * can reach the server, unless they join that lobby again first. Decision by
 * Tuomas Ukkola (GitHub toumas), 2026-12-27.
 *
 * The model is the player's last word for each of two lobbies: out after
 * Leave, in after joining. The driver leaves on the app's own pages, as a
 * lobby's guest or host or from a voyage, with a network, with one that has
 * died unnoticed, or with one that dies a few milliseconds later. Then the
 * player waits, opens the app again, or joins this lobby or another. It reads
 * the page the phone shows after Leave and, with a network, both tables.
 *
 * Limits: one tab. A Leave tapped while the phone knows it is offline is
 * ignored, as the phone-session oracle says. Who left a voyage cannot join it
 * again. A phone that never reaches the server again leaves its seat there.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, OTHERS, press, tell } = phone;
const LAW = "left-for-good";
const OTHER = "BBBBBB";

// --- Histories --------------------------------------------------------------

const AFTER = [
  "offline",
  "back",
  "reopen",
  "reopen offline",
  "join other",
  "join again",
] as const;
interface History {
  as: "guest" | "host" | "sailor";
  /** Milliseconds from Leave until the network dies; null if it does not. */
  dies: number | null;
  after: (typeof AFTER)[number][];
  /** The page came over HTTPS. */
  secure: boolean;
  /** The host's tap as I leave, in milliseconds from the network's return. */
  host: { does: "remove" | "start"; at: number } | null;
}
const arbitrary: fc.Arbitrary<History> = fc.record({
  as: fc.constantFrom("guest", "host", "sailor"),
  // A message arrives after 5 ms. At 0 the network died before the tap.
  dies: fc.option(fc.integer({ min: 0, max: 8 }), { nil: null, freq: 4 }),
  after: fc.array(fc.constantFrom(...AFTER), { maxLength: 4 }),
  secure: fc.boolean(),
  // The phone asks as soon as it has seen the table, 5 ms after it gets through.
  host: fc.option(
    fc.record({
      does: fc.constantFrom("remove", "start"),
      at: fc.integer({ min: 0, max: 12 }),
    }),
    { nil: null, freq: 2 },
  ),
});
const plain: History = {
  as: "guest",
  dies: 0,
  after: [],
  secure: false,
  host: null,
};
const cases: Record<string, History> = {
  "guest left": { ...plain, dies: null },
  "host left": { ...plain, as: "host", dies: null },
  "sailor left": { ...plain, as: "sailor", dies: null },
  "guest, lost": plain,
  "host, lost": { ...plain, as: "host" },
  "sailor, lost": { ...plain, as: "sailor" },
  "lost, then reopened": { ...plain, after: ["reopen"] },
  "lost, then in another": { ...plain, after: ["join other"] },
  "lost, then in it again": { ...plain, after: ["join again"] },
  secure: { ...plain, secure: true },
  "removed as they leave": { ...plain, host: { does: "remove", at: 4 } },
  "sailed as they leave": { ...plain, host: { does: "start", at: 4 } },
  "in it again and reopened": { ...plain, after: ["join again", "reopen"] },
  "in it again after a reload": {
    ...plain,
    after: ["reopen offline", "join again"],
  },
  "in it again, then in another": {
    ...plain,
    after: ["join again", "join other"],
  },
  "in it again and offline": {
    ...plain,
    after: ["join again", "offline", "back"],
  },
};

// --- Model ------------------------------------------------------------------

interface Look {
  here: boolean;
  other: boolean;
}
/** What the host does as I leave: they are at the table, so I am a guest. */
const tapOf = ({ as, dies, host }: History) =>
  as === "guest" && dies !== null ? host : null;
/** Nobody joins a voyage. */
const isUnderWay = (h: History) =>
  h.as === "sailor" || tapOf(h)?.does === "start";

function walk(h: History) {
  const { as, dies, after, secure } = h;
  const isClosed = isUnderWay(h);
  const tap = tapOf(h);
  const reached = new Set<string>([dies === null ? `${as} left` : ""]);
  if (dies !== null && dies < 5) reached.add(`${as}, lost`);
  if (secure && dies === 0) reached.add("secure");
  if (dies === 0 && tap?.at === 4)
    reached.add(
      tap.does === "start" ? "sailed as they leave" : "removed as they leave",
    );
  const [first, second] = after;
  if (dies === 0 && !isClosed) {
    if (first === "reopen offline" && second === "join again")
      reached.add("in it again after a reload");
    if (first === "join again" && second === "reopen")
      reached.add("in it again and reopened");
  }
  let here = false;
  let other = false;
  const looks: Look[] = [];
  for (const [i, act] of after.entries()) {
    if (dies === 0 && i === 0) {
      if (act === "reopen") reached.add("lost, then reopened");
      if (act === "join other") reached.add("lost, then in another");
      if (act === "join again" && !isClosed) {
        reached.add("lost, then in it again");
        if (after[1] === "join other")
          reached.add("in it again, then in another");
      }
    }
    // Whoever joins a lobby gives up the other: the one-lobby oracle's law.
    if (act === "join other") {
      other = true;
      here = false;
    }
    if (act === "join again" && !isClosed) {
      here = true;
      other = false;
      if (after[i + 1] === "offline" && after[i + 2] === "back")
        reached.add("in it again and offline");
    }
    if (act !== "offline" && act !== "reopen offline")
      looks.push({ here, other });
  }
  looks.push({ here, other });
  reached.delete("");
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone(["AAAAAA", OTHER], observe, async () => {
    if (h.secure) phone.goSecure();
    let here = "AAAAAA";
    if (h.as === "host") {
      await phone.load("/en/identify?next=create");
      await press("Save Profile");
      await phone.pass(200);
      here = localStorage.getItem("kraken_lobby_code") as string;
      for (const id of OTHERS)
        await tell(here, id, phone.enter("JOIN_LOBBY", id, `Player ${id}`));
    } else await phone.scan(here);
    if (h.as === "sailor") {
      await tell(here, "p0", { type: "START_GAME" });
      await press("End Session?");
    }
    const comings = phone.comings(here);
    if (h.dies === 0) phone.mute();
    await press(h.as === "sailor" ? "Leave" : "Abandon Ship", undefined, 0);
    if (h.dies !== null) {
      await phone.pass(h.dies);
      await phone.cut();
    }
    await phone.pass(100);
    observe("page", window.location.pathname);

    const seats = () => ({
      here: phone.seated(here),
      other: phone.seated(OTHER),
    });
    const tap = tapOf(h);
    const isClosed = isUnderWay(h);
    if (tap) {
      await phone.reach();
      await phone.pass(tap.at);
      await tell(
        here,
        "p0",
        tap.does === "start"
          ? { type: "START_GAME" }
          : { type: "KICK_PLAYER", targetPlayerId: ME },
      );
    }
    let joins = 0;
    for (const act of h.after) {
      if (act === "offline") {
        await phone.drop();
        continue;
      }
      if (act === "reopen offline") {
        await phone.drop();
        await phone.load("/en/");
        continue;
      }
      if (act === "back") await phone.back();
      else phone.heal();
      if (act === "reopen") await phone.load("/en/");
      if (act === "join other") await phone.scan(OTHER);
      if (act === "join again" && !isClosed) {
        const before = comings();
        await phone.scan(here);
        // They may still have had the seat; if not, they get it once.
        joins += Math.min(1, comings() - before);
      }
      await phone.back();
      observe("seats", seats());
    }
    await phone.back();
    observe("seats", seats());
    // Leaving never seats the player anew, for the others to see.
    observe("seated anew", comings() - joins);
    observe("connections", phone.connections());
    phone.calls.length = 0;
    await phone.load("/en/");
    observe(
      "calls",
      phone.calls.map((code) => (code === here ? "here" : "other")),
    );
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Look[]>({
  id: LAW,
  owns: ["app/context/leaving.ts"],
  law: {
    statement:
      "For every Leave a player taps, they lose their seat as soon as their phone can reach the server, unless they join that lobby again first.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: a player who taps Leave loses their seat as soon as their phone can reach the server, unless they join that lobby again first.",
    limits:
      "One tab, two lobbies. A Leave tapped while the phone knows it is offline is ignored, and who left a voyage cannot join it again.",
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
  check: (_, trace, looks) => {
    const { here, other } = looks[looks.length - 1];
    const owed: [string, unknown[]][] = [
      ["page", ["/en/"]],
      ["seats", looks],
      ["seated anew", [0]],
      // Once it is done, the phone is connected to its own lobby only.
      ["connections", [here || other ? 1 : 0]],
      // Nor does it call another when the page is loaded again.
      ["calls", [here ? ["here"] : other ? ["other"] : []]],
    ];
    const verdicts = owed.map(([what, values]) =>
      check(LAW, trace, what, values),
    );
    return verdicts.find((v) => v.kind !== "pass") ?? verdicts[0];
  },
  calibrations: calibration(LAW, "guest, lost", "seats", {
    here: true,
    other: false,
  }),
});
