/**
 * This oracle owns the screens on which a player waits for others: the
 * request they have sent, and the three rituals and the role picking that
 * begin once everyone has agreed.
 *
 * ```ts
 * handleFeedTheKrakenRequest("p1") // → "Waiting for Player p1…" until p1 answers
 * handleFeedTheKrakenRequest("p1") // → no such screen while p0's request is open
 * claimCabinSearchRole("CREW") // → the list has p3 "Pending", also while p3 is offline
 * ```
 *
 * Whom does the table wait for when one phone is off? Still for that player:
 * no ritual begins without them, so a screen that leaves them out shows a
 * full table that never moves. And a request can come to nothing at once,
 * because another one is open; a screen that waits for its answer then waits
 * for good.
 *
 * For every waiting screen, it appears only while the game is really waiting,
 * and it names everyone the game is waiting for, including offline players.
 * Decision by Tuomas Ukkola (GitHub toumas), 2026-12-25.
 *
 * The model knows who has been asked and who has not answered. The driver
 * plays the other phones on the real server, takes some of them offline and
 * taps my own answers on the app's page. After every step it reads the
 * screen: the names in the box that waits for an answer, or the rows of the
 * list that are not marked as done.
 *
 * Limits: my phone is connected, and its player is in the game. A player who
 * has yet to choose a role or a post sees the choice and no list. Someone
 * else's request may show on a screen my player opens for the same action, as
 * long as it is true. The lobby waits for its host and is not judged.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import * as phone from "./phone";

const { ME, MY_NAME, OTHERS, press, pick, shown, tell } = phone;
const CODE = "AAAAAA";
const LAW = "waiting-screens";

// --- Histories --------------------------------------------------------------

const REQUESTS = ["search", "flog", "feed", "silence"] as const;
type Request = (typeof REQUESTS)[number];
const CHECKS = ["ritual", "stash", "inspection", "picking"] as const;
type Check = (typeof CHECKS)[number];
/** I ask p1 for something, perhaps while p0's request to p2 is open. */
interface Asking {
  ask: Request;
  open: Request | null;
  offline: boolean;
  end: "yes" | "no" | "withdrawn";
}
/** Everyone has to agree: these do, in this order, and then these go. */
interface Agreeing {
  check: Check;
  agree: string[];
  offline: string[];
  fed: boolean; // p2 is out of the game
}
type History = Asking | Agreeing;

const arbitrary: fc.Arbitrary<History> = fc.oneof(
  fc.record({
    ask: fc.constantFrom(...REQUESTS),
    open: fc.option(fc.constantFrom(...REQUESTS), { nil: null }),
    offline: fc.boolean(),
    end: fc.constantFrom("yes" as const, "no" as const, "withdrawn" as const),
  }),
  fc.record({
    check: fc.constantFrom(...CHECKS),
    agree: fc.shuffledSubarray([ME, ...OTHERS]),
    offline: fc.subarray(OTHERS.slice(1)),
    fed: fc.boolean(),
  }),
);
const asking = { open: null, offline: false, end: "yes" } as const;
const agreeing = { agree: [ME, "p1"], offline: ["p3"], fed: false };
const cases: Record<string, History> = {
  ...Object.fromEntries(
    REQUESTS.map((ask) => [`${ask} asked`, { ...asking, ask }]),
  ),
  ...Object.fromEntries(
    REQUESTS.map((ask, i) => [
      `${ask} refused`,
      { ...asking, ask, open: REQUESTS[(i + 1) % 4] },
    ]),
  ),
  ...Object.fromEntries(
    CHECKS.map((check) => [`${check} offline`, { ...agreeing, check }]),
  ),
  "target offline": { ...asking, ask: "feed", offline: true, end: "no" },
  withdrawn: { ...asking, ask: "flog", end: "withdrawn" },
  "someone is out": { ...agreeing, check: "stash", fed: true },
  "all agreed": {
    check: "ritual",
    agree: [ME, ...OTHERS],
    offline: [],
    fed: false,
  },
};

// --- Model ------------------------------------------------------------------

/** Whom the game waits for, and whether my phone has to say so. */
interface Wait {
  names: string[];
  shown: boolean;
}
const name = (id: string) => (id === ME ? MY_NAME : `Player ${id}`);
const NOBODY: Wait = { names: [], shown: false };
/** Roles are picked before the voyage, when nobody has been fed. */
const isOut = (h: Agreeing) => h.fed && h.check !== "picking";

function model(h: History): Wait[] {
  if ("ask" in h) {
    const mine = { names: [name("p1")], shown: true };
    const theirs = { names: [name("p2")], shown: false };
    return h.open ? [theirs, NOBODY] : [mine, NOBODY];
  }
  const waits = [ME, ...OTHERS].filter((id) => !(isOut(h) && id === "p2"));
  // p0 starts the ritual or the stash, and has agreed by starting it.
  const starts = h.check === "ritual" || h.check === "stash";
  const missing = new Set(waits);
  if (starts) missing.delete("p0");
  const look = (): Wait =>
    missing.size === 0
      ? NOBODY
      : {
          names: [...missing].map(name).sort(),
          shown: starts || !missing.has(ME),
        };
  const looks = [look()];
  for (const id of h.agree) {
    missing.delete(id);
    looks.push(look());
  }
  return [...looks, look()];
}

function reached(h: History) {
  if ("ask" in h) {
    if (h.open) return [`${h.ask} refused`];
    return [
      `${h.ask} asked`,
      ...(h.offline ? ["target offline"] : []),
      ...(h.end === "withdrawn" ? ["withdrawn"] : []),
    ];
  }
  const last = model(h).at(-1) as Wait;
  return [
    ...(last.shown && h.offline.some((id) => last.names.includes(name(id)))
      ? [`${h.check} offline`]
      : []),
    ...(isOut(h) && last.shown ? ["someone is out"] : []),
    ...(last === NOBODY ? ["all agreed"] : []),
  ];
}

// --- Driver -----------------------------------------------------------------

const ASK: Record<Request, [string, string, string, string]> = {
  search: ["Cabin Search", "Confirm Search", "CABIN_SEARCH", "searcherId"],
  flog: ["Flogging", "Flog Player", "FLOGGING", "hostId"],
  feed: ["Feed the Kraken", "Feed to Kraken", "FEED_THE_KRAKEN", "captainId"],
  silence: [
    "Off with the Tongue",
    "Silence Sailor",
    "OFF_WITH_TONGUE",
    "captainId",
  ],
};
/** What starts it, each other player's yes, my own, and its screen's words. */
const AGREE: Record<
  Check,
  {
    start: phone.Message;
    yes: (id: string) => phone.Message[];
    mine: () => Promise<void>;
    words: string;
  }
> = {
  ritual: {
    start: { type: "START_CONVERSION", initiatorId: "p0" },
    yes: () => [{ type: "RESPOND_CONVERSION", accept: true }],
    mine: () => press("Accepted"),
    words: "A ritual has begun. All players must accept to proceed.",
  },
  stash: {
    start: { type: "START_CULT_GUNS_STASH", initiatorId: "p0" },
    yes: () => [{ type: "CONFIRM_CULT_GUNS_STASH_READY" }],
    mine: () => press("I'm Ready"),
    words: "The ritual is about to begin. All players must confirm to proceed.",
  },
  inspection: {
    start: { type: "START_CULT_CABIN_SEARCH", initiatorId: "p0" },
    yes: () => [{ type: "CLAIM_CULT_CABIN_SEARCH_ROLE", role: "CREW" }],
    mine: () => press("Crew Member"),
    words: "Cult Cabin Search",
  },
  picking: {
    start: { type: "START_GAME" },
    yes: (id) => [
      { type: "SELECT_ROLE", role: DEAL[id] },
      { type: "CONFIRM_ROLE" },
    ],
    mine: async () => {
      await press(/^Sailor/);
      await press("Confirm");
    },
    words: "Choose Your Role",
  },
};
const DEAL: Record<string, string> = {
  p0: "SAILOR",
  p1: "SAILOR",
  p2: "PIRATE",
  p3: "PIRATE",
  p4: "CULT_LEADER",
};

/** The box around a text that holds the button closing or cancelling it. */
function box(words: string) {
  const isCancel = (b: Element) => /^Cancel/.test(b.textContent?.trim() ?? "");
  let e: Element | null | undefined = shown("*").find(
    (x) =>
      !x.children.length && x.textContent === words && !x.closest("button"),
  );
  while (e && ![...e.querySelectorAll("button")].some(isCancel))
    e = e.parentElement;
  return e;
}
/** The names my screen says it waits for; null when it says nothing. */
function waitsFor(words: string): string[] | null {
  const names = [ME, ...OTHERS].map(name);
  const answer = box("Waiting for Confirmation");
  if (answer) return names.filter((n) => answer.textContent?.includes(n));
  const list = box(words);
  if (!list) return null;
  const rows = names.flatMap((n) => {
    let row: Element | null | undefined = [...list.querySelectorAll("*")].find(
      (x) => !x.children.length && x.textContent === n,
    );
    while (row && row.textContent === n) row = row.parentElement;
    return row
      ? [{ n, done: !/Pending|Offline/.test(row.textContent ?? "") }]
      : [];
  });
  if (!rows.length) return null;
  return rows
    .filter((r) => !r.done)
    .map((r) => r.n)
    .sort();
}

async function answer(what: Request, to: string, from: string, yes: boolean) {
  const [, , type, asker] = ASK[what];
  const reply = type === "FLOGGING" ? "CONFIRMATION_RESPONSE" : "RESPONSE";
  await tell(CODE, from, {
    type: `${type}_${reply}`,
    [asker]: to,
    confirmed: yes,
  });
}

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([CODE], observe, async () => {
    const host = (message: phone.Message) => tell(CODE, "p0", message);
    const deal = async () => {
      await host({ type: "SET_ROLE_DISTRIBUTION_MODE", mode: "manual" });
      await host({ type: "START_GAME" });
    };
    const agree = async (check: Check, id: string) => {
      const { yes, mine } = AGREE[check];
      if (id === ME) await mine();
      else for (const message of yes(id)) await tell(CODE, id, message);
    };
    await phone.scan(CODE);
    await deal();
    const picking = "check" in h && h.check === "picking";
    if (!picking) {
      for (const id of [ME, ...OTHERS]) await agree("picking", id);
      await press("To the Voyage!");
    }
    if ("ask" in h) {
      const look = () => observe("waits", waitsFor("Waiting for Confirmation"));
      if (h.open)
        await host({ type: `${ASK[h.open][2]}_REQUEST`, targetPlayerId: "p2" });
      const [title, submit] = ASK[h.ask];
      await press(title);
      await pick("p1");
      await press(submit);
      if (h.offline) await phone.lose(CODE, "p1");
      look();
      if (h.end === "withdrawn") await host({ type: "CANCEL_REMOVAL_REQUEST" });
      else if (h.open) await answer(h.open, "p0", "p2", h.end === "yes");
      else {
        await tell(CODE, "p1", phone.enter("JOIN_LOBBY", "p1", name("p1")));
        await answer(h.ask, ME, "p1", h.end === "yes");
      }
      // Time enough for a phone that would give up by itself.
      await phone.pass(45_000);
      look();
      return;
    }
    const { start, words } = AGREE[h.check];
    if (isOut(h)) {
      await host({ type: "FEED_THE_KRAKEN_REQUEST", targetPlayerId: "p2" });
      await answer("feed", "p0", "p2", true);
      await press("Done", "Fed to the Kraken");
    }
    if (!picking) await host(start);
    const look = () => observe("waits", waitsFor(words));
    look();
    for (const id of h.agree) {
      if (!(id === "p2" && isOut(h))) {
        const first = id === "p0" && ["ritual", "stash"].includes(h.check);
        if (!first) await agree(h.check, id);
      }
      look();
    }
    for (const id of h.offline) await phone.lose(CODE, id);
    look();
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Wait[]>({
  id: LAW,
  owns: ["app/components/WaitingOverlay.tsx"],
  law: {
    statement:
      "For every waiting screen, it appears only while the game is really waiting, and it names everyone the game is waiting for, including offline players.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-25: a waiting screen appears only while the game is really waiting, and names everyone it is waiting for, offline players too.",
    limits:
      "A connected phone whose player is in the game: the four requests, the three rituals and the role picking. The lobby is not judged.",
  },
  histories: {
    arbitrary,
    runs: 25,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([label, value]) => ({
      name: label,
      enters: [label],
      build: (): History => value,
    })),
  },
  model,
  reached,
  driver,
  check: (_, trace, expected) => {
    const seen = (c: string) =>
      trace.filter((x) => x.checkpoint === c).map((x) => x.value);
    return (
      differs("error", LAW, seen("error"), []) ??
      differs(
        "waits",
        LAW,
        seen("waits"),
        // A true screen that my phone does not owe is allowed.
        expected.map(({ names, shown }, i) =>
          shown || (names.length && seen("waits")[i]) ? names : null,
        ),
      ) ??
      pass
    );
  },
  calibrations: [
    {
      name: "a screen that names nobody",
      law: LAW,
      history: { constructed: "search asked" },
      corrupt: (trace) =>
        trace.map((x, i) => (i ? x : { checkpoint: "waits", value: [] })),
    },
  ],
});
