/**
 * This oracle owns the word a player gets when somebody declines what they
 * asked: they read it, also if their phone was away, until they close it.
 *
 * ```ts
 * ask("Flogging", "p1"); p1Declines() // → "The player denied the flogging."
 * ask("Flogging", "p1"); goOffline(); p1Declines(); comeBack() // → the same
 * close(); reload() // → it stays closed
 * ```
 *
 * Why did a phone that was away hear nothing? The answer was one message to
 * the phones connected just then. The request was over by the time the asker
 * came back, and nothing said how it had ended.
 *
 * For every request a player declines, the asker is told, also if they were
 * offline or reloading at the time, until they close the message. Decision by
 * Tuomas Ukkola (GitHub toumas), 2026-12-27.
 *
 * The model is one message: there after a no, gone once closed, once the
 * player asks again, or once the voyage it was about is over. The driver has
 * the host ask p1 for each of the four things on the real pages and server,
 * with the phone there, asleep, offline or reloading as p1 declines. After
 * every step it counts the message on the screen, and it looks at what the
 * server sends the others: that is not for them to read.
 *
 * Limits: a player who asks again has read the last answer, as the
 * closed-notices oracle says. One request is open at a time.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { viewFor } from "../visibility";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, OTHERS, pick, press, tell } = phone;
const LAW = "told-declined";

// --- Histories --------------------------------------------------------------

const ASKS = {
  search: {
    opens: "Cabin Search",
    asks: "Confirm Search",
    withdraws: "Cancel Search",
    answer: "CABIN_SEARCH_RESPONSE",
    says: "The player denied the cabin search.",
  },
  flog: {
    opens: "Flogging",
    asks: "Flog Player",
    withdraws: "Cancel Request",
    answer: "FLOGGING_CONFIRMATION_RESPONSE",
    says: "The player denied the flogging.",
  },
  feed: {
    opens: "Feed the Kraken",
    asks: "Feed to Kraken",
    withdraws: "Cancel Request",
    answer: "FEED_THE_KRAKEN_RESPONSE",
    says: "The player refused to be fed to the Kraken.",
  },
  silence: {
    opens: "Off with the Tongue",
    asks: "Silence Sailor",
    withdraws: "Cancel Request",
    answer: "OFF_WITH_TONGUE_RESPONSE",
    says: "The player refused to be silenced.",
  },
} as const;
const AWAY = ["here", "asleep", "offline", "reloading"] as const;
const THEN = [
  "close",
  "reload",
  "reconnect",
  "withdraw",
  "again",
  "voyage",
] as const;
interface History {
  ask: keyof typeof ASKS;
  away: (typeof AWAY)[number];
  after: (typeof THEN)[number][];
}
const arbitrary: fc.Arbitrary<History> = fc.record({
  ask: fc.constantFrom(...(Object.keys(ASKS) as (keyof typeof ASKS)[])),
  away: fc.constantFrom(...AWAY),
  after: fc.array(fc.constantFrom(...THEN), { maxLength: 4 }),
});
const cases: Record<string, History> = {
  ...Object.fromEntries(
    Object.keys(ASKS).flatMap((ask) =>
      AWAY.map((away): [string, History] => [
        `${ask}, ${away}`,
        { ask: ask as History["ask"], away, after: [] },
      ]),
    ),
  ),
  "closed, then reloaded": {
    ask: "flog",
    away: "offline",
    after: ["close", "reload"],
  },
  "unread, then reloaded": { ask: "feed", away: "here", after: ["reload"] },
  "asked again": { ask: "search", away: "here", after: ["withdraw", "reload"] },
  "declined again": { ask: "silence", away: "here", after: ["close", "again"] },
  "voyage over": { ask: "feed", away: "offline", after: ["voyage"] },
};

// --- Model ------------------------------------------------------------------

function walk({ ask, away, after }: History) {
  let told = true;
  const looks = [told];
  const reached = [`${ask}, ${away}`];
  for (const step of after) {
    if (step === "reload")
      reached.push(told ? "unread, then reloaded" : "closed, then reloaded");
    if (step === "withdraw" && told) reached.push("asked again");
    if (step === "again" && !told) reached.push("declined again");
    if (step === "voyage" && told) reached.push("voyage over");
    if (["close", "withdraw", "voyage"].includes(step)) told = false;
    if (step === "again") told = true;
    looks.push(told);
  }
  return { looks: looks.map(Number), reached: [...new Set(reached)] };
}

// --- Driver -----------------------------------------------------------------

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([], observe, async () => {
    const { opens, asks, withdraws, answer, says } = ASKS[h.ask];
    await phone.load("/en/identify?next=create");
    await press("Save Profile");
    await phone.pass(200);
    const code = localStorage.getItem("kraken_lobby_code") as string;
    for (const id of OTHERS)
      await tell(code, id, phone.enter("JOIN_LOBBY", id, `Player ${id}`));
    await press("Start Voyage");

    const message = () =>
      phone.shown("p").filter((p) => p.textContent === says);
    const look = () => {
      observe("told", message().length);
      const { value, context } = phone.at(code);
      const others = OTHERS.map((id) => viewFor(id, { value, context }));
      observe(
        "others",
        others.some((view) => view.context.results.some((r) => "to" in r)),
      );
    };
    const isOpen = () =>
      phone.shown("button").some((b) => b.textContent === asks);
    const ask = async () => {
      if (!isOpen()) await press(opens);
      await pick("p1");
      await press(asks);
    };
    const decline = () =>
      tell(code, "p1", {
        type: answer,
        searcherId: ME,
        hostId: ME,
        captainId: ME,
        confirmed: false,
      });
    const reconnect = async () => {
      await phone.drop();
      await phone.back();
    };
    const steps: Record<(typeof THEN)[number], () => Promise<unknown>> = {
      close: async () => {
        const button = message()[0]?.nextElementSibling;
        if (button) await phone.tap(button);
      },
      reload: () => phone.load("/en/game"),
      reconnect,
      withdraw: async () => {
        await ask();
        await press(withdraws);
      },
      again: async () => {
        await ask();
        await decline();
      },
      voyage: async () => {
        await phone.use((game) => void game.handleBackToLobby());
        await press("Start Voyage");
      },
    };

    await ask();
    if (h.away === "asleep") phone.freeze();
    if (h.away === "offline" || h.away === "reloading") await phone.drop();
    await decline();
    if (h.away === "asleep") await phone.thaw();
    if (h.away === "reloading") await phone.load("/en/game");
    if (h.away === "offline" || h.away === "reloading") await phone.back();
    look();
    for (const step of h.after) {
      await steps[step]();
      look();
    }
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, number[]>({
  id: LAW,
  owns: [
    "app/components/Notices.tsx",
    "party/index.ts#GameServer.onMessage",
    "party/visibility.ts#viewFor",
    "party/machine/prompts.ts#denialNotice",
    "party/machine/gameMachine.ts#withResult",
  ],
  law: {
    statement:
      "For every request a player declines, the asker is told, also if they were offline or reloading at the time, until they close the message; nobody else is.",
    authority:
      'Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: the asker of a declined request is told, even if they were offline or reloading, until they close the message. party/index.ts: "Tell the asker when the prompted player declines."',
    limits:
      "One request at a time, by the host. A player who asks again has read the last answer, and a voyage that ends takes it along.",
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
    const told = check(LAW, trace, "told", looks);
    return told.kind === "pass"
      ? check(
          LAW,
          trace,
          "others",
          looks.map(() => false),
        )
      : told;
  },
  calibrations: calibration(LAW, "flog, offline", "told", 0),
});
