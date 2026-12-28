/**
 * This oracle owns the buttons of the game screen: what each tap leads to, for
 * a player in the game or out of it, host or not, whatever the table is busy
 * with.
 *
 * ```ts
 * p1Asks("p2"); tap("Cult's Guns Stash") // → "Another request is waiting for an answer."
 * p1Asks("p2"); tap("Denial of Command?"); tap("Yes, I Deny Command") // → the same, and I am still in the game
 * p1Asks("p2"); tap("Back to Lobby?"); tap("Confirm") // → everyone is in the lobby
 * ```
 *
 * What does a player believe who denies command while p2 thinks about a
 * request? The table takes nothing meanwhile, and dropped the tap without a
 * word. The screen had closed as if it were done, so the player put the phone
 * away and stayed in the game.
 *
 * For every action button on the game screen, a tap does what it says or the
 * screen says why not. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27.
 * For every ritual a player starts, it begins or their screen says why not,
 * also when another player's request got there first (decided on 2026-12-28).
 * That Back to Lobby always works is the endgame oracle's law.
 *
 * Four things decide a tap, the first that holds giving the reason: the
 * player is out of the game, the Cult has won, the voyage has had all it may
 * of that action, and a request or a ritual is open. The model keeps these
 * and whether the tap was the host's. When the screen says why not, the phone
 * sends the table nothing. The driver taps on the app's page while
 * the others act on the real server. After each tap it reads what the screen
 * says, which screen it opened, and what became of the table; and before it,
 * which buttons are there and which are marked as used.
 *
 * Limits: a button that opens a list of players does what it says by opening
 * it; what the list does is the action-screens oracle's. A ritual covers the
 * screen of a player in the game, who then has no button to tap, or whose tap
 * just before it came too late. My phone stays connected.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, OTHERS, press, tell, use } = phone;
const LAW = "dashboard-taps";
const CODE = "AAAAAA";

// --- Histories --------------------------------------------------------------

const PICKS = ["search", "silence", "flog", "feed"] as const;
const RITUALS = ["convert", "arm", "inspect"] as const;
const HOSTS = ["reset", "lobby", "call off"] as const;
const BUTTONS = [
  ...PICKS,
  ...RITUALS,
  "deny",
  "stay",
  "leave",
  ...HOSTS,
  "feedback",
] as const;
type Pick = (typeof PICKS)[number];
type Ritual = (typeof RITUALS)[number];
type Used = Pick | Ritual;
type Button = (typeof BUTTONS)[number];
/** What the table is asked for at the tap itself. */
const CROSSERS = [...RITUALS, "deny"] as const;
type Crosser = (typeof CROSSERS)[number];
type Act =
  | `tap ${Button}`
  | `cross ${Crosser} ${Pick}` // my tap leaves just before p1's request arrives
  | `open ${Used}` // p1 begins it, and it waits
  | `use ${Used}` // the others carry it out
  | "settle" // p1 calls off what waits
  | "win";
type History = { host: boolean; acts: Act[] };
const tap = (b: Button): Act => `tap ${b}`;
const open = (what: Used): Act => `open ${what}`;
const cross = (what: Crosser, request: Pick): Act => `cross ${what} ${request}`;
const CROSSINGS = CROSSERS.flatMap((b) => PICKS.map((p) => cross(b, p)));
const spend = (what: Used): Act => `use ${what}`;

const arbitrary: fc.Arbitrary<History> = fc.record({
  host: fc.boolean(),
  acts: fc.array(
    fc.oneof(
      { weight: 9, arbitrary: fc.constantFrom<Act>(...BUTTONS.map(tap)) },
      {
        weight: 5,
        arbitrary: fc.constantFrom<Act>(...[...PICKS, ...RITUALS].map(open)),
      },
      {
        weight: 4,
        arbitrary: fc.constantFrom<Act>(...[...PICKS, ...RITUALS].map(spend)),
      },
      {
        weight: 3,
        arbitrary: fc.constantFrom<Act>(...CROSSINGS),
      },
      { weight: 2, arbitrary: fc.constantFrom<Act>("settle") },
      { weight: 1, arbitrary: fc.constantFrom<Act>("win") },
    ),
    { maxLength: 10, size: "max" },
  ),
});
const ACTIONS: Button[] = [...PICKS, ...RITUALS, "deny"];
const every = ACTIONS.map(tap);
const game = (acts: Act[], host = true): History => ({ host, acts });
const cases: Record<string, History> = {
  "out leaves": game([tap("deny"), tap("leave")], false),
  done: game(every),
  "guest's": game(
    [open("flog"), "tap feedback", "settle", tap("arm"), tap("inspect")],
    false,
  ),
  "stays, then leaves": game([tap("stay"), tap("leave")]),
  "called off": game([open("flog"), tap("call off"), tap("convert")]),
  "reset undoes": game([spend("flog"), tap("reset"), tap("flog")]),
  ...Object.fromEntries(
    PICKS.map((what): [string, History] => [
      `busy: ${what}`,
      game([open(what), ...every, tap("call off")]),
    ]),
  ),
  ...Object.fromEntries(
    PICKS.map((what): [string, History] => [
      `home from ${what}`,
      game([open(what), tap("lobby")]),
    ]),
  ),
  "reset from a request": game([open("feed"), tap("reset"), tap("convert")]),
  ...Object.fromEntries(
    RITUALS.map((what): [string, History] => [
      `home from ${what}`,
      game([tap("deny"), open(what), tap("convert"), tap("lobby")]),
    ]),
  ),
  ...Object.fromEntries(
    PICKS.map((what): [string, History] => [
      `used: ${what}`,
      game([
        spend(what),
        tap(what),
        spend(what),
        open(what === "flog" ? "feed" : "flog"),
        tap(what),
      ]),
    ]),
  ),
  ...Object.fromEntries(
    RITUALS.map((what): [string, History] => [
      `used: ${what}`,
      game([
        ...Array.from({ length: LIMIT(what) - 1 }, () => spend(what)),
        tap(what),
        spend(what),
        open("flog"),
        tap(what),
      ]),
    ]),
  ),
  ...Object.fromEntries(
    CROSSINGS.map((act): [string, History] => [
      act,
      game([act, tap("convert")], act.startsWith("cross arm")),
    ]),
  ),
  won: game(["win", ...every, tap("lobby")]),
  "won, and out": game([tap("deny"), "win", ...every]),
};

// --- Model ------------------------------------------------------------------

/** How often a voyage allows each. */
function LIMIT(what: Used) {
  if (what === "convert") return 3;
  return what === "search" || what === "feed" ? 2 : 1;
}
const isRitual = (what: string): what is Ritual =>
  RITUALS.some((r) => r === what);

const STARTS: Record<Ritual, string> = {
  convert: "START_CONVERSION",
  arm: "START_CULT_GUNS_STASH",
  inspect: "START_CULT_CABIN_SEARCH",
};
/** What each tap asks of the table, if anything. */
const SENDS: Partial<Record<Button, string>> = {
  ...STARTS,
  deny: "DENIAL_OF_COMMAND",
  leave: "LEAVE_LOBBY",
  reset: "RESET_GAME",
  lobby: "BACK_TO_LOBBY",
  "call off": "CANCEL_REMOVAL_REQUEST",
};
interface Look {
  /** Why nothing came of the tap. */
  says: string | null;
  opens: string | null;
  /** What the phone asks of the table: nothing, when the screen says why not. */
  sends: string[];
  /** What the table is busy with after it, or where the player is. */
  table: string;
  isOut: boolean;
  /** Of a tap that crossed a request: what is still said once that is over. */
  after?: string | null;
}
/** A button and its look: used up, or one of its group. */
type Shown = [string, string];
function walk({ host, acts }: History) {
  let used: Partial<Record<Used, number>> = {};
  let isOut = false;
  let hasWon = false;
  let busy: Used | null = null;
  let place = "";
  const steps: Act[] = [];
  const looks: (Look | null)[] = [];
  const boards: Shown[][] = [];
  const reached = new Set<string>();
  const isSpent = (what: Used) => (used[what] ?? 0) >= LIMIT(what);
  const add = (what: Used) => {
    used[what] = (used[what] ?? 0) + 1;
  };
  let isReset = false;
  let wasCalledOff = false;

  for (const act of acts) {
    if (place) break;
    const [k, ...rest] = act.split(" ");
    const what = rest.join(" ");
    const board = (): Shown[] => [
      ...[...PICKS, ...RITUALS].map(
        (b): Shown => [
          b,
          isSpent(b) ? "used" : isRitual(b) ? "cult" : "captain",
        ],
      ),
      ["deny", "danger"],
      ["session", "plain"],
      ["feedback", "plain"],
      ...(host ? ["reset", "lobby"] : []).map((b): Shown => [b, "plain"]),
      ...(host && busy && !isRitual(busy)
        ? [["call off", "cult"] as Shown]
        : []),
    ];
    let look: Look | null = null;
    if (k === "tap") {
      const b = what as Button;
      if ((b === "reset" || b === "lobby") && !host) continue;
      if (b === "call off" && (!host || !busy || isRitual(busy))) continue;
      boards.push(board());
      const seen: Look = {
        says: null,
        opens: null,
        sends: [],
        table: "",
        isOut,
      };
      if (ACTIONS.includes(b)) {
        const spent = b !== "deny" && isSpent(b as Used);
        const isPick = PICKS.some((p) => p === b);
        if (isOut) seen.says = "out";
        else if (hasWon) seen.says = "won";
        else if (spent) seen.says = `${b} is used`;
        else if (isPick) seen.opens = b;
        else if (busy) {
          // A denial stays open under the reason, to be tried again.
          seen.says = "busy";
          if (b === "deny") seen.opens = b;
        } else if (b === "deny") isOut = true;
        else seen.opens = b;
        if (isOut && hasWon) reached.add("won, and out");
        else if (hasWon) reached.add("won");
        if (spent && busy && !isOut) reached.add(`used: ${b}`);
        if (seen.says === "busy") reached.add(`busy: ${busy}`);
        if (seen.opens === "inspect") reached.add(host ? "done" : "guest's");
        if (wasCalledOff && b === "convert") reached.add("called off");
        if (isReset && b === "convert") reached.add("reset from a request");
        if (isReset && b === "flog") reached.add("reset undoes");
      } else if (b === "leave") {
        reached.add(isOut ? "out leaves" : "stays, then leaves");
        place = "home";
      } else if (b === "lobby") {
        if (busy) reached.add(`home from ${busy}`);
        place = "lobby";
      } else if (b === "feedback") seen.opens = b;
      else if (b === "call off") {
        busy = null;
        wasCalledOff = true;
      } else if (b === "reset") {
        used = {};
        isOut = hasWon = false;
        busy = null;
        isReset = true;
      }
      look = {
        ...seen,
        sends: !seen.says && SENDS[b] ? [SENDS[b]] : [],
        isOut: isOut && place === "",
        table:
          place ||
          (seen.opens && isRitual(seen.opens)
            ? seen.opens
            : hasWon
              ? "won"
              : (busy ?? "idle")),
      };
    } else if (k === "cross") {
      const [b, asks] = rest as [Crosser, Pick];
      if (busy || hasWon || isOut || isSpent(asks)) continue;
      if (b !== "deny" && isSpent(b)) continue;
      // The request came first, so the table takes nothing else.
      reached.add(act);
      look = {
        says: "busy",
        // A denial stays open under the reason, to be tried again.
        opens: b === "deny" ? b : null,
        sends: [SENDS[b] as string],
        table: asks,
        isOut: false,
        after: null,
      };
    } else if (k === "open") {
      const u = what as Used;
      if (busy || hasWon || isSpent(u) || (isRitual(u) && !isOut)) continue;
      busy = u;
    } else if (k === "use") {
      const u = what as Used;
      if (busy || hasWon || isSpent(u)) continue;
      add(u);
    } else if (act === "settle") {
      if (!busy) continue;
      busy = null;
    } else {
      // Two feedings are all a voyage has.
      if (busy || hasWon || isSpent("feed")) continue;
      add("feed");
      hasWon = true;
    }
    steps.push(act);
    looks.push(look);
  }
  return {
    steps,
    looks: looks.filter((l) => l !== null),
    boards,
    reached: [...reached],
  };
}

// --- Driver -----------------------------------------------------------------

const QUIZ = 31_000;
/** Each button on the screen, and the one that shows its screen is open. */
const LABELS: Record<string, [string, string?]> = {
  search: ["Cabin Search", "Confirm Search"],
  silence: ["Off with the Tongue", "Silence Sailor"],
  flog: ["Flogging", "Flog Player"],
  feed: ["Feed the Kraken", "Feed to Kraken"],
  convert: ["Conversion to Cult"],
  arm: ["Cult's Guns Stash"],
  inspect: ["Cult Cabin Search"],
  deny: ["Denial of Command?", "Yes, I Deny Command"],
  session: ["End Session?"],
  reset: ["Reset Game?"],
  lobby: ["Back to Lobby?"],
  "call off": ["Call off the request waiting for Player p2"],
  feedback: ["Send Feedback"],
};
const WORDS: Record<string, string> = {
  "You've been eliminated and cannot perform actions.": "out",
  "The Cult Leader was fed to the Kraken! The Cult Leader and all Cultists immediately win the game.":
    "won",
  "Another request is waiting for an answer.": "busy",
  "Cabin Search can only be used 2 times per game.": "search is used",
  "Off with the Tongue has already been used this game.": "silence is used",
  "Flogging has already been used this game.": "flog is used",
  "The Kraken can only be fed 2 times per game.": "feed is used",
  "The conversion ritual can only be performed 3 times per game.":
    "convert is used",
  "Cult's Guns Stash has already been used this game.": "arm is used",
  "Cult Cabin Search has already been used this game.": "inspect is used",
};
const REQUESTS: Record<Pick, [string, string]> = {
  search: ["CABIN_SEARCH_REQUEST", "CABIN_SEARCH_RESPONSE"],
  silence: ["OFF_WITH_TONGUE_REQUEST", "OFF_WITH_TONGUE_RESPONSE"],
  flog: ["FLOGGING_REQUEST", "FLOGGING_CONFIRMATION_RESPONSE"],
  feed: ["FEED_THE_KRAKEN_REQUEST", "FEED_THE_KRAKEN_RESPONSE"],
};
const PHASES: [string, string][] = [
  ["cabinSearchAction", "search"],
  ["offWithTongueAction", "silence"],
  ["floggingAction", "flog"],
  ["feedTheKraken", "feed"],
  ["conversion", "convert"],
  ["gunsStash", "arm"],
  ["cultCabinSearch", "inspect"],
  ["idle", "idle"],
  ["over", "won"],
];
const LOOKS = [
  ["text-slate-500", "used"],
  ["text-cyan-", "captain"],
  ["text-amber-", "cult"],
  ["text-red-", "danger"],
  ["text-slate-300", "plain"],
];
/** The button behind it, its header, its heading and its warning. */
const DENIAL = [
  "Denial of Command?",
  "Denial of Command?",
  "Denial of Command?",
  "This action is irreversible. You will be eliminated from the game.",
];
const LEADER = "p4";

function driver(h: History, observe: (c: string, v: unknown) => void) {
  const { steps } = walk(h);
  return phone.withPhone([CODE], observe, async () => {
    let alerted: string | null = null;
    vi.stubGlobal("alert", (text: string) => {
      alerted = text;
    });
    const table = () => phone.at(CODE).context;
    const plays = (p: string) =>
      table().players.some((x) => x.id === p && !x.isEliminated);
    const has = (label: string) =>
      phone.shown("button").some((b) => b.textContent?.trim() === label);
    const amIn = () => plays(ME);

    /** p1 begins it; a yes from everyone asked carries it out. */
    const begin = async (what: Used, target = "p2") => {
      if (isRitual(what))
        await tell(CODE, "p1", { type: STARTS[what], initiatorId: "p1" });
      else
        await tell(CODE, "p1", {
          type: REQUESTS[what][0],
          targetPlayerId: target,
        });
    };
    const everyone = async (message: (i: number) => phone.Message) => {
      for (const [i, p] of OTHERS.filter(plays).entries())
        await tell(CODE, p, message(i));
    };
    const carryOut = async (what: Used, target: string) => {
      await begin(what, target);
      if (!isRitual(what)) {
        await tell(CODE, target, { type: REQUESTS[what][1], confirmed: true });
        if (what === "flog") await press("Done", "Flogging Result");
        if (what === "feed") await press("Done");
        return;
      }
      if (what === "convert") {
        await everyone(() => ({ type: "RESPOND_CONVERSION", accept: true }));
        if (amIn()) await press("Accepted");
      } else if (what === "arm") {
        await everyone(() => ({ type: "CONFIRM_CULT_GUNS_STASH_READY" }));
        if (amIn()) await press("I'm Ready");
      } else {
        await everyone((i) => ({
          type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
          role: ["CAPTAIN", "NAVIGATOR", "LIEUTENANT"][i] ?? "CREW",
        }));
        if (amIn()) await press("Crew Member");
      }
      await phone.pass(QUIZ);
      await use((g) => g.ritualResult?.close());
    };
    /** Whoever began it calls it off. */
    const callOff = async () => {
      const phase = JSON.stringify(phone.at(CODE).value);
      await tell(
        CODE,
        "p1",
        phase.includes("conversion")
          ? { type: "RESPOND_CONVERSION", accept: false }
          : phase.includes("gunsStash")
            ? { type: "CANCEL_CULT_GUNS_STASH" }
            : phase.includes("cultCabinSearch")
              ? { type: "CANCEL_CULT_CABIN_SEARCH" }
              : { type: "CANCEL_REMOVAL_REQUEST" },
      );
      await use((g) => g.ritualResult?.close());
    };
    const board = () => {
      const buttons = phone
        .shown('[data-testid="game-view"] button')
        .map((b): [string, string] => [
          b.textContent?.trim() ?? "",
          LOOKS.find(([c]) => b.className.includes(c))?.[1] ?? "bare",
        ]);
      return Object.entries(LABELS).flatMap(([what, [label]]): Shown[] => {
        const found = buttons.filter(([text]) => text.startsWith(label));
        return found.map(([text, look]) => [
          what,
          text === (look === "used" ? `${label} (Used)` : label)
            ? look
            : "torn",
        ]);
      });
    };
    const where = () => {
      const { value } = phone.at(CODE);
      if (!table().players.some((p) => p.id === ME)) return "home";
      const phase = JSON.stringify(value);
      return phase.includes("lobby")
        ? "lobby"
        : (PHASES.find(([p]) => phase.includes(`"${p}"`))?.[1] ?? phase);
    };
    const tapOn = async (b: Button) => {
      alerted = null;
      phone.arrived();
      const before = where();
      const name = b === "stay" || b === "leave" ? "session" : b;
      const label = LABELS[name][0];
      await press(has(label) ? label : `${label} (Used)`);
      let denial: string | null = null;
      if (b === "deny" && has("Yes, I Deny Command")) {
        const warned = phone.texts().filter((x) => DENIAL.includes(x));
        await press("Yes, I Deny Command");
        if (has("Yes, I Deny Command")) denial = b;
        if (`${warned}` !== `${DENIAL}`) denial = "torn";
      }
      if (b === "stay") await press("Stay");
      if (b === "leave") await press("Leave");
      if (b === "reset") await press("Reset Game?");
      if (b === "lobby") await press("Confirm");
      const table = where();
      const sends = phone.arrived();
      const said = phone.texts().find((x) => x in WORDS) ?? null;
      const opened = PICKS.find((p) => has(LABELS[p][1] as string));
      const isFeedback = b === "feedback" && has("Cancel");
      observe("tap", {
        says: WORDS[alerted ?? said ?? ""] ?? null,
        opens:
          opened ??
          denial ??
          (isFeedback
            ? "feedback"
            : isRitual(b) && table === b && before !== b
              ? b
              : null),
        sends,
        table,
        isOut: phone
          .at(CODE)
          .context.players.some((p) => p.id === ME && p.isEliminated),
      });
      // Back to the game screen.
      if (said) {
        const words = phone.shown("p").find((p) => p.textContent === said);
        const close = words?.parentElement?.querySelector("button");
        await phone.tap(close as Element);
      }
      if (opened || isFeedback || has("Yes, I Deny Command"))
        await press("Cancel");
      if (isRitual(b) && table === b && before !== b) await callOff();
    };

    /** p1's request is at the table as I tap, and not yet on my phone. */
    const tapAcross = async (b: Crosser, asks: Pick) => {
      if (b === "deny") await press(LABELS.deny[0]);
      phone.arrived();
      await phone.atOnce(async () => {
        await begin(asks);
        await press(LABELS[b][b === "deny" ? 1 : 0] as string, undefined, 0);
      });
      const heard = () => {
        const said = phone.texts().find((x) => x in WORDS);
        return said ? WORDS[said] : null;
      };
      const tapped = {
        says: heard(),
        opens: has("Yes, I Deny Command") ? "deny" : null,
        sends: phone.arrived(),
        table: where(),
        isOut: !amIn(),
      };
      await callOff();
      observe("tap", { ...tapped, after: heard() });
      if (tapped.opens) await press("Cancel");
    };

    await phone.scan(CODE);
    if (h.host) {
      // Everyone else leaves the lobby and comes back, so I am the host.
      for (const p of OTHERS) await tell(CODE, p, { type: "LEAVE_LOBBY" });
      for (const p of OTHERS)
        await tell(CODE, p, phone.enter("JOIN_LOBBY", p, `Player ${p}`));
      await use((g) => void g.setRoleDistributionMode("manual"));
      await use((g) => g.startGame());
    } else {
      const mode = { type: "SET_ROLE_DISTRIBUTION_MODE", mode: "manual" };
      await tell(CODE, "p0", mode);
      await tell(CODE, "p0", { type: "START_GAME" });
    }
    const deck = ["SAILOR", "SAILOR", "PIRATE", "PIRATE", "CULT_LEADER"];
    for (const [i, p] of OTHERS.entries()) {
      await tell(CODE, p, { type: "SELECT_ROLE", role: deck[i] });
      await tell(CODE, p, { type: "CONFIRM_ROLE" });
    }
    await use((g) => void g.selectRole("SAILOR"));
    await use((g) => void g.confirmRole());
    await press("To the Voyage!");
    for (const act of steps) {
      const [k, ...rest] = act.split(" ");
      const what = rest.join(" ");
      if (k === "tap") {
        observe("board", board());
        await tapOn(what as Button);
      } else if (k === "cross") await tapAcross(...(rest as [Crosser, Pick]));
      else if (k === "open") await begin(what as Used);
      else if (k === "use") {
        const victims = what === "feed" ? ["p3", "p0"] : ["p2"];
        await carryOut(what as Used, victims.find(plays) as string);
      } else if (act === "settle") await callOff();
      else await carryOut("feed", LEADER);
    }
  });
}

// --- Law --------------------------------------------------------------------

const TAP =
  "For every action button on the game screen, a tap does what it says or the screen says why not.";
oracleProperty<History, ReturnType<typeof walk>>({
  id: LAW,
  owns: [
    "app/components/ActionButtons.tsx",
    "app/components/views/DenialView.tsx",
    "app/hooks/useWaiting.ts",
    "party/machine/prompts.ts#isTooLate",
  ],
  law: {
    statement: TAP,
    authority: `Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: ${TAP} 2026-12-28: For every ritual a player starts, it begins or their screen says why not, also when another player's request got there first.`,
    limits:
      "What a list of players does once open is the action-screens oracle's. A ritual covers the screen of a player in the game, also when it began just before their tap. A crossing request is not Feed the Kraken. The phone stays connected.",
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
  model: walk,
  reached: (h) => walk(h).reached,
  driver,
  check: (_, trace, { looks, boards }) => {
    const result = check(
      LAW,
      trace,
      "board",
      boards.map((b) => {
        const order = Object.keys(LABELS);
        return [...b].sort((x, y) => order.indexOf(x[0]) - order.indexOf(y[0]));
      }),
    );
    return result.kind === "pass" ? check(LAW, trace, "tap", looks) : result;
  },
  calibrations: calibration(LAW, "busy: flog", "tap", {
    says: null,
    opens: null,
    sends: [],
    table: "flog",
    isOut: false,
  }),
});
