/**
 * This oracle owns the five action screens a Captain opens to choose a
 * player: whom they show as picked, whom a request goes to, and when they
 * close.
 *
 * ```ts
 * open("Flogging"); pick("p2"); press("Cancel"); open("Flogging") // → nobody is picked
 * pick("p3"); p3Leaves(); press("Flog Player") // → "Please select a player first.", and nobody is asked
 * open("Off with the Tongue"); anotherCaptainUsesIt() // → the screen closes
 * pick("p2"); atOnce(p0AsksP1, press("Flog Player")) // → "Another request is waiting for an answer."
 * open("Flogging"); p0Flogs("p1") // → no "Waiting for Player p1…" on my screen: p0 waits, not I
 * ```
 *
 * Why not leave the last pick in place? The next tap then flogs somebody whom
 * nobody chose this time. The screens are also open while the table goes on:
 * the player picked may leave or be fed to the Kraken, the action may be used
 * up, and a request for it then goes nowhere without a word.
 *
 * For every action screen, it opens with nobody picked, and a request goes
 * out only for a player who can be asked. If the action is no longer
 * possible, the screen closes or says why. "Please select a player first.";
 * the rest by decision of Tuomas Ukkola (GitHub toumas), 2026-12-26.
 *
 * For every request a player sends from a player list, the picked player is
 * asked, or the sender's screen closes, shows what began instead, or says why
 * not, also when something else reached the table first. For every request
 * that waits for an answer, only the player who made it sees the waiting
 * window and its Cancel button. Decisions by the same, 2026-12-29.
 *
 * The model plays the voyage by its rules: who is aboard, in the game and
 * has a tongue, what has been used, and which request is open. The driver
 * opens, picks and submits on the app's own page while the others act on the
 * real server. After every step it reads the open screen, the picked player
 * and what the screen says; after a submit, whom the table is asking, and
 * whose answer my waiting window waits for. In a crossing, the others' act is
 * at the table just before my tap, and my phone has yet to hear of it.
 *
 * Limits: a screen that is still open after a refusal may keep its pick, and
 * is closed before it is read. Another Captain's feeding closes my feeding
 * screen even if one more is allowed. My phone stays connected.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, press, shown, tell } = phone;
const CODE = "AAAAAA";
const LAW = "action-screens";

// --- Histories --------------------------------------------------------------

const ASKS = ["search", "flog", "feed", "silence"] as const;
type Ask = (typeof ASKS)[number];
type Action = Ask | "deny";
const PLAYERS = ["p0", "p1", "p2", "p3"] as const;
const STEPS = [
  "cancel",
  "submit yes",
  "submit no",
  "submit withdrawn",
  "submit twice", // two taps, before the first is heard of
  "submit jilted", // declined, and then the picked player leaves
  "cross left", // my tap crosses the picked player's leaving
  "cross fed", // or their being fed to the Kraken
  "cross spent", // or another Captain's use of the same action
  "cross ritual", // or a ritual, which is then called off
  "free", // the player another Captain asks declines
  "out", // I am fed to the Kraken
  "win", // the Cult Leader is fed
  "reset", // the host starts the voyage over
  "cover", // a ritual takes the screen, and is called off
] as const;
type Step =
  | (typeof STEPS)[number]
  | `open ${Action}`
  | `pick ${(typeof PLAYERS)[number]}`
  | `table ${Ask}` // another Captain does it
  | `hold ${Ask}` // another Captain asks, and waits
  | `cross ${Ask}` // the same, just before my tap
  | `leave ${"p1" | "p2" | "p3"}`;
const some = <T extends Step>(weight: number, ...list: T[]) => ({
  weight,
  arbitrary: fc.constantFrom<Step>(...list),
});
const steps = fc.array(
  fc.oneof(
    some(8, ...ASKS.map((a): Step => `open ${a}`), "open deny"),
    some(8, ...PLAYERS.map((p): Step => `pick ${p}`)),
    some(8, "submit yes", "submit yes", "submit no", "submit withdrawn"),
    some(
      3,
      "submit twice",
      "submit jilted",
      ...ASKS.map((a): Step => `cross ${a}`),
    ),
    some(3, "cross left", "cross fed", "cross spent", "cross ritual"),
    some(4, ...ASKS.map((a): Step => `table ${a}`)),
    some(2, ...ASKS.map((a): Step => `hold ${a}`), "free"),
    some(2, "leave p1", "leave p2", "leave p3"),
    some(3, "cancel", "cover", "reset"),
    some(1, "out", "win"),
  ),
  { maxLength: 14, size: "max" },
);
/** How often a voyage allows each. */
const LIMIT: Record<Ask, number> = { search: 2, flog: 1, feed: 2, silence: 1 };
const cases: Record<string, Step[]> = {
  "reopened after cancel": ["open flog", "pick p2", "cancel", "open flog"],
  "reopened after use": ["open feed", "pick p1", "submit yes", "open feed"],
  covered: ["open silence", "pick p1", "cover", "submit yes"],
  "nobody picked": ["open search", "submit yes", "pick p1", "submit no"],
  "picked left": ["open flog", "pick p3", "leave p3", "submit yes"],
  "picked fed": ["open search", "pick p1", "table feed", "submit yes"],
  "picked, back again": ["open flog", "pick p1", "table feed", "reset"],
  "used up search": ["open search", "table search", "table search"],
  "used up flog": ["open flog", "table flog", "open flog"],
  "used up feed": ["table feed", "open feed", "table feed", "open feed"],
  "used up silence": ["open silence", "table silence", "open silence"],
  "another waits": ["hold feed", "open flog", "pick p2", "submit yes", "free"],
  "waits, then asked": ["hold search", "open feed", "pick p2"].concat([
    "submit yes",
    "free",
    "submit yes",
  ]) as Step[],
  "I am out": ["open deny", "out", "open flog"],
  "cult won": ["open search", "win", "open flog"],
  "told, then another asks": ["open search", "submit yes", "table search"],
  ...Object.fromEntries(
    ASKS.flatMap((mine) => [
      ...ASKS.map((theirs): [string, Step[]] => [
        `${mine} crossed ${theirs}`,
        [`open ${mine}`, "pick p2", `cross ${theirs}`, "free", "submit yes"],
      ]),
      ...(["left", "fed", "spent", "ritual"] as const).map(
        (what): [string, Step[]] => [
          `${mine} crossed ${what}`,
          [
            // The last one it takes, for those a voyage allows twice.
            ...(what === "spent" && LIMIT[mine] === 2
              ? [`table ${mine}` as Step]
              : []),
            `open ${mine}`,
            "pick p3",
            `cross ${what}`,
            "pick p2",
            "submit no",
          ],
        ],
      ),
      [`${mine} twice`, [`open ${mine}`, "pick p2", "submit twice"]],
      [`${mine} jilted`, [`open ${mine}`, "pick p2", "submit jilted"]],
      [
        `${mine} beside theirs`,
        [`open ${mine}`, `hold ${mine}`, "cancel", `open ${mine}`],
      ],
    ]),
  ),
  "crossed, then closed": ["open flog", "pick p2", "cross feed", "cancel"],
  withdrawn: ["open silence", "pick p2", "submit withdrawn", "open silence"],
};

// --- Model ------------------------------------------------------------------

interface Look {
  open: Action | null;
  picked: string | null;
  says: "pick" | "busy" | null;
  waitsFor: null;
}
interface Asked {
  asked: string | null;
  /** Whose answer my waiting window waits for. */
  waitsFor: string | null;
  says: Look["says"];
}

function walk(history: readonly Step[]) {
  const aboard = new Set<string>([...PLAYERS, ME]);
  const out = new Set<string>();
  const silent = new Set<string>();
  const used: Record<Ask, number> = { search: 0, flog: 0, feed: 0, silence: 0 };
  let won = false;
  let waiting = null as { ask: Ask; target: string } | null;
  let now: Look = { open: null, picked: null, says: null, waitsFor: null };
  let closedOnce = false;
  let toldBusy = false;
  let lostPick = false;
  const looks: (Look | Asked)[] = [];
  const reached = new Set<string>();

  const close = () => {
    now = { open: null, picked: null, says: null, waitsFor: null };
  };
  const plays = (id: string) => aboard.has(id) && !out.has(id);
  const allowed = (ask: Ask) => !won && used[ask] < LIMIT[ask];
  const canPick = (id: string) =>
    plays(id) && !(now.open === "silence" && silent.has(id));
  /** The first player another Captain can do it to, as the driver picks. */
  const victim = (ask: Ask) =>
    PLAYERS.slice(1).find(
      (p) => plays(p) && !(ask === "silence" && silent.has(p)),
    );
  const complete = (ask: Ask, target: string) => {
    used[ask]++;
    if (ask === "feed") out.add(target);
    if (ask === "silence") silent.add(target);
  };
  /** The table has moved on: what the open screen can still say or do. */
  const settle = (why: string) => {
    const { open, picked } = now;
    if (!open) return;
    if (won || out.has(ME) || (open !== "deny" && !allowed(open))) {
      reached.add(
        won ? "cult won" : out.has(ME) ? "I am out" : `used up ${open}`,
      );
      return close();
    }
    if (picked && !canPick(picked)) {
      now.picked = null;
      lostPick = why === "fed";
      reached.add(`picked ${why}`);
    }
    if (now.says === "busy" && !waiting) now.says = null;
    if (now.says === "pick" && waiting) now.says = null;
  };

  /** Another Captain asks: their request waits, if only for a moment. */
  const asks = (ask: Ask, target: string) => {
    waiting = { ask, target };
    settle("");
  };

  for (const step of history) {
    const [act, what] = step.split(" ");
    now = { ...now };
    if (act === "open" && !now.open) {
      const can = what === "deny" ? !won : allowed(what as Ask);
      if (can && !out.has(ME)) {
        now.open = what as Action;
        if (closedOnce) reached.add("reopened after cancel");
        if (used[what as Ask]) reached.add("reopened after use");
      } else if (won) reached.add("cult won");
    }
    if (act === "cancel" && now.open) {
      if (now.says === "busy") reached.add("crossed, then closed");
      if (now.picked) closedOnce = true;
      close();
    }
    if (act === "pick" && now.open && now.open !== "deny" && canPick(what)) {
      now.picked = what;
      if (now.says === "pick") now.says = null;
    }
    if (act === "submit" && now.open && now.open !== "deny") {
      const ask = now.open;
      const target = waiting ? null : now.picked;
      looks.push({
        asked: target,
        waitsFor: target,
        says: waiting ? "busy" : target ? null : "pick",
      });
      if (what === "twice" && target) reached.add(`${ask} twice`);
      if (waiting) {
        now.says = "busy";
        toldBusy = true;
        reached.add("another waits");
      } else if (!target) {
        now.says = "pick";
        reached.add("nobody picked");
      } else {
        if (toldBusy) reached.add("waits, then asked");
        if (what === "yes" || what === "twice") complete(ask, target);
        if (what === "withdrawn") reached.add("withdrawn");
        if (what === "jilted" && target !== "p0") {
          aboard.delete(target);
          // I have asked for nothing since, so I am told nothing.
          looks.push({ asked: null, waitsFor: null, says: null });
          reached.add(`${ask} jilted`);
        }
        close();
        settle("");
      }
    }
    if (act === "cross" && now.open && now.open !== "deny" && now.picked) {
      const mine = now.open;
      const picked = now.picked;
      if (waiting || won) {
        // The driver makes no such crossing.
      } else if (what === "left") {
        if (picked !== "p0") {
          aboard.delete(picked);
          settle("left");
          now.says = "pick";
          reached.add(`${mine} crossed left`);
        }
      } else if (what === "fed") {
        if (picked !== "p0" && allowed("feed")) {
          complete("feed", picked);
          settle("fed");
          if (mine === "feed") close();
          if (now.open) now.says = "pick";
          reached.add(`${mine} crossed fed`);
        }
      } else if (what === "ritual") {
        now.picked = null;
        reached.add(`${mine} crossed ritual`);
      } else {
        const ask = what === "spent" ? mine : (what as Ask);
        const target = victim(ask);
        if (
          target &&
          allowed(ask) &&
          (what !== "spent" || used[ask] + 1 === LIMIT[ask])
        ) {
          reached.add(`${mine} crossed ${what}`);
          if (what === "spent") {
            complete(ask, target);
            settle("fed");
            if (ask === "feed") close();
          } else {
            asks(ask, target);
            now.says = "busy";
            if (what === mine) reached.add(`${mine} beside theirs`);
          }
        }
      }
    }
    if (act === "table" && !waiting && !won) {
      const ask = what as Ask;
      const target = victim(ask);
      if (target && allowed(ask)) {
        if (now.says === "pick") reached.add("told, then another asks");
        asks(ask, target);
        waiting = null;
        complete(ask, target);
        settle("fed");
        if (ask === "feed" && now.open === "feed") close();
      }
    }
    if (act === "hold" && !waiting && !won) {
      const target = victim(what as Ask);
      if (target && allowed(what as Ask)) {
        if (now.open === what) reached.add(`${what} beside theirs`);
        asks(what as Ask, target);
      }
    }
    if (act === "free" && waiting) {
      waiting = null;
      settle("");
    }
    if (act === "leave" && aboard.has(what)) {
      aboard.delete(what);
      // Whoever leaves, the open request is called off (the removal oracle).
      waiting = null;
      settle("left");
    }
    if (act === "out" && !waiting && allowed("feed") && plays(ME)) {
      complete("feed", ME);
      settle("");
    }
    if (act === "win" && !waiting && allowed("feed")) {
      used.feed++;
      won = true;
      settle("");
    }
    if (act === "reset") {
      if (now.open && lostPick) reached.add("picked, back again");
      for (const ask of ASKS) used[ask] = 0;
      out.clear();
      silent.clear();
      won = false;
      waiting = null;
      settle("");
    }
    if (act === "cover" && !waiting && !won && plays(ME)) {
      if (now.open && now.picked) reached.add("covered");
      now.picked = now.says = null;
    }
    looks.push(now);
  }
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

const DEAL = ["SAILOR", "SAILOR", "PIRATE", "PIRATE", "CULT_LEADER"];
/** The button on the dashboard, the one on the screen, and the messages. */
const SCREENS: Record<Action, [string, string]> = {
  search: ["Cabin Search", "Confirm Search"],
  flog: ["Flogging", "Flog Player"],
  feed: ["Feed the Kraken", "Feed to Kraken"],
  silence: ["Off with the Tongue", "Silence Sailor"],
  deny: ["Denial of Command?", "Yes, I Deny Command"],
};
const MESSAGES: Record<Ask, [string, string, string]> = {
  search: ["CABIN_SEARCH_REQUEST", "CABIN_SEARCH_RESPONSE", "searcherId"],
  flog: ["FLOGGING_REQUEST", "FLOGGING_CONFIRMATION_RESPONSE", "hostId"],
  feed: ["FEED_THE_KRAKEN_REQUEST", "FEED_THE_KRAKEN_RESPONSE", "captainId"],
  silence: ["OFF_WITH_TONGUE_REQUEST", "OFF_WITH_TONGUE_RESPONSE", "captainId"],
};

function driver(
  history: readonly Step[],
  observe: (checkpoint: string, value: unknown) => void,
) {
  return phone.withPhone([CODE], observe, async () => {
    // A button of the dashboard may explain itself in a browser dialog.
    vi.stubGlobal("alert", () => {});
    const table = () => phone.at(CODE).context;
    const has = (text: string) =>
      shown("button").some((b) => b.textContent?.trim() === text);
    const open = () =>
      (Object.keys(SCREENS) as Action[]).find((a) => has(SCREENS[a][1])) ??
      null;
    /** The request on the table, if one waits. */
    const pending = () => {
      const c = table();
      const status = {
        search: c.captainCabinSearchStatus,
        flog: c.floggingStatus,
        feed: c.feedTheKrakenStatus,
        silence: c.offWithTongueStatus,
      };
      for (const ask of ASKS)
        if (status[ask]?.state === "PENDING")
          return { ask, target: status[ask]?.targetPlayerId as string };
      return null;
    };
    const answer = async (confirmed: boolean, from: string) => {
      const { ask, target } = pending() as NonNullable<
        ReturnType<typeof pending>
      >;
      const [, type, asker] = MESSAGES[ask];
      if (target === ME) await press("Accept Fate");
      else await tell(CODE, target, { type, [asker]: from, confirmed });
    };
    /** Reads and closes the results that lie over the screens. */
    const readResults = async () => {
      if (phone.texts().includes("Cabin Searched")) {
        await press("Done", "Cabin Searched");
        await press("Confirm");
      }
      while (has("Done")) await press("Done");
    };
    const victim = (ask: Ask) =>
      table().players.find(
        (p) =>
          ["p1", "p2", "p3"].includes(p.id) &&
          !p.isEliminated &&
          (ask !== "silence" || p.hasTongue),
      )?.id;
    const request = async (ask: Ask, target: string | undefined) => {
      if (!target || pending()) return false;
      const [type] = MESSAGES[ask];
      await tell(CODE, "p0", { type, targetPlayerId: target });
      return pending() !== null;
    };
    const says = (): Look["says"] => {
      const texts = phone.texts();
      return texts.includes("Please select a player first.")
        ? "pick"
        : texts.some((t) => /^Another request is waiting/.test(t))
          ? "busy"
          : null;
    };
    /** Whose answer my waiting window waits for, and that it can be closed. */
    const waitsFor = () => {
      const names = phone
        .texts()
        .flatMap((t) => /^Waiting for Player (\w+)\.\.\.$/.exec(t)?.[1] ?? []);
      const canCancel = has("Cancel Search") || has("Cancel Request");
      return names.length || canCancel ? names.join() || "nobody" : null;
    };
    const look = () => {
      const radios = shown("input[type=radio]") as HTMLInputElement[];
      observe("screen", {
        open: open(),
        picked: radios.find((x) => x.checked)?.value ?? null,
        says: says(),
        waitsFor: waitsFor(),
      });
    };
    const guns = (type: string) =>
      tell(CODE, "p0", { type, initiatorId: "p0" });
    /** What reaches the table before my tap; null when it cannot happen. */
    const rival = (what: string, mine: Ask, picked: string) => {
      const c = table();
      if (
        pending() ||
        (c.results ?? []).some((x) => "cultVictory" in x && x.cultVictory)
      )
        return null;
      const used: Record<Ask, number> = {
        search: c.cabinSearchCount ?? 0,
        flog: c.isFloggingUsed ? 1 : 0,
        feed: c.feedTheKrakenCount ?? 0,
        silence: c.isOffWithTongueUsed ? 1 : 0,
      };
      const carryOut = async (ask: Ask, target: string) => {
        if (await request(ask, target)) await answer(true, "p0");
      };
      if (what === "ritual") return () => guns("START_CULT_GUNS_STASH");
      if (what === "left")
        return picked === "p0"
          ? null
          : () => tell(CODE, picked, { type: "LEAVE_LOBBY" });
      if (what === "fed")
        return picked === "p0" || used.feed === LIMIT.feed
          ? null
          : () => carryOut("feed", picked);
      const ask = what === "spent" ? mine : (what as Ask);
      const target = victim(ask);
      if (!target || used[ask] === LIMIT[ask]) return null;
      if (what !== "spent") return () => request(ask, target);
      return used[ask] + 1 === LIMIT[ask] ? () => carryOut(ask, target) : null;
    };

    await phone.scan(CODE);
    await phone.sail(CODE, "SAILOR", DEAL);
    for (const step of history) {
      const [act, what] = step.split(" ");
      const screen = open();
      if (act === "open" && !screen) {
        const [title] = SCREENS[what as Action];
        if (has(title)) await press(title);
      }
      if (act === "cancel" && screen) await press("Cancel");
      if (act === "pick") {
        const [radio] = shown(
          `input[type=radio][value="${what}"]`,
        ) as HTMLInputElement[];
        if (radio && !radio.disabled) await phone.tap(radio);
      }
      if (act === "submit" && screen && screen !== "deny") {
        const before = pending();
        const send = () => press(SCREENS[screen][1]);
        if (what === "twice")
          await phone.atOnce(async () => {
            // No wait: the second comes before the table can answer.
            await press(SCREENS[screen][1], undefined, 0);
            await send();
          });
        else await send();
        const mine = before ? null : pending();
        observe("screen", {
          asked: mine?.target ?? null,
          waitsFor: waitsFor(),
          says: says(),
        });
        if (mine && what === "withdrawn") {
          await press(screen === "search" ? "Cancel Search" : "Cancel Request");
        } else if (mine) {
          await answer(what === "yes" || what === "twice", ME);
          await readResults();
          if (what === "jilted" && mine.target !== "p0") {
            await tell(CODE, mine.target, { type: "LEAVE_LOBBY" });
            observe("screen", {
              asked: pending()?.target ?? null,
              waitsFor: waitsFor(),
              says: says(),
            });
          }
          if (open()) await press("Cancel");
        }
      }
      const picked = (shown("input[type=radio]") as HTMLInputElement[]).find(
        (x) => x.checked,
      )?.value;
      if (act === "cross" && screen && screen !== "deny" && picked) {
        const first = rival(what, screen, picked);
        if (first)
          await phone.atOnce(async () => {
            await first();
            await press(SCREENS[screen][1]);
          });
        if (first && what === "ritual") await guns("CANCEL_CULT_GUNS_STASH");
      }
      if (act === "table" && (await request(what as Ask, victim(what as Ask))))
        await answer(true, "p0");
      if (act === "hold") await request(what as Ask, victim(what as Ask));
      if (act === "free" && pending()) await answer(false, "p0");
      if (act === "leave" && table().players.some((p) => p.id === what))
        await tell(CODE, what, { type: "LEAVE_LOBBY" });
      if (act === "out" && (await request("feed", ME)))
        await answer(true, "p0");
      if (act === "win" && (await request("feed", "p4")))
        await answer(true, "p0");
      if (act === "reset") await tell(CODE, "p0", { type: "RESET_GAME" });
      if (act === "cover") {
        await tell(CODE, "p0", {
          type: "START_CULT_GUNS_STASH",
          initiatorId: "p0",
        });
        await tell(CODE, "p0", { type: "CANCEL_CULT_GUNS_STASH" });
      }
      await readResults();
      look();
    }
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<Step[], (Look | Asked)[]>({
  id: LAW,
  owns: [
    "app/components/PlayerSelectionList.tsx#Submit",
    "app/utils/voyage-actions.ts#hasCultWon",
    "party/machine/prompts.ts#isTooLate",
  ],
  law: {
    statement:
      "For every action screen, it opens with nobody picked, and a request goes out only for a player who can be asked. If the action is no longer possible, the screen closes or says why. For every request a player sends from a player list, the picked player is asked, or the sender's screen closes, shows what began instead, or says why not, also when something else reached the table first. For every request that waits for an answer, only the player who made it sees the waiting window and its Cancel button.",
    authority:
      'app/i18n/locales/en/common.json: "Please select a player first."; Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: an action screen opens with nobody picked, asks only a player who can be asked, and closes or says why once its action is no longer possible. The same, 2026-12-29: a request that comes second, and the waiting window of the player who asked.',
    limits:
      "A connected phone. A screen still open after a refusal may keep its pick. Another Captain's feeding closes my feeding screen.",
  },
  histories: {
    arbitrary: steps,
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
  check: (_, trace, expected) => check(LAW, trace, "screen", expected),
  calibrations: calibration(LAW, "nobody picked", "screen", {
    open: "search",
    picked: "p1",
    says: null,
    waitsFor: null,
  }),
});
