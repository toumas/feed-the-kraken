/**
 * This oracle owns what a phone does about its seat while its connection
 * comes and goes: when it says the host removed its player, where it then
 * goes, whether a removed player can slip back in, and what a tap does while
 * it reconnects.
 *
 * ```ts
 * scan("BBBBBB") // → in BBBBBB, and no word of the lobby it was in before
 * // the host kicks a sleeping phone; it wakes → "You were removed from the lobby by the host."
 * // the host kicks a phone in its lobby → the home page, with no "Leave site?" first
 * // the phone loses its connection; tap "Abandon Ship" → still in the lobby
 * ```
 *
 * Why is a missing seat not enough to know? A phone that has just connected
 * is sent the table before it has joined it, so its own player is always
 * missing at first. And a phone that slept through the kick sees no change at
 * all: it asks for its seat as it does after every nap. Only the server can
 * tell a removed player from one who is new. And the browser that asks "Leave
 * site?" before a player closes their lobby by accident asks the same of a
 * phone that is on its way home. A player who then stays is left in a lobby
 * that is gone, without a word.
 *
 * For every phone, "You were removed from the lobby by the host" appears only
 * when the host removed that player from the lobby they are in. For every
 * player the host removes, the phone goes to the home page and shows the
 * notice, without asking first. For every kicked player, reconnecting or
 * reopening the app never gives the seat back; only joining again does. For
 * every tap made while the phone is disconnected, nothing changes on the
 * phone or at the table; Leave, too, waits for a tap made once it is back.
 * Decisions by Tuomas Ukkola (GitHub toumas), 2026-12-25. That a kicked
 * player does see the notice is e2e/kick_player.spec.ts.
 *
 * The model keeps, for two lobbies, who sits there, whom the host removed and
 * whether a voyage runs, and for the phone the lobby it is in. The network
 * may take a join with it as it goes; the phone then asks again. The driver
 * runs the app's own pages in a browser on an in-memory network to the real
 * server. A player whose browser asks "Leave site?" stays. The driver looks
 * for the notice on the screen, the page it is on, and the seat both at the
 * table and on the phone. For a tap it opens each control the way a player
 * does, takes the network away, presses it, and compares the page, screen,
 * storage and table before and after. Nor may the tap reach the server later.
 *
 * Limits: a phone counts as disconnected once its socket has closed. Controls
 * that touch only the phone, such as opening a screen or closing a result,
 * are not taps here. Joining a lobby needs the network, as loading the page
 * does. A lobby left in another tab is left while this tab is connected, and
 * whether the browser asks there is not said. The home page is the English one.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, OTHERS, press, pick, tell, use } = phone;
const NOTICE = "You were removed from the lobby by the host.";
const by = "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-25: ";

const CODES = ["AAAAAA", "BBBBBB"] as const;

// --- Taps: histories --------------------------------------------------------

// Each control that asks the table for something: who I am there, what the
// table and the phone did before, the tap itself, and the message it is.
interface Tap {
  as: "guest" | "host" | "leader";
  before?: (code: string) => Promise<void>;
  tap: () => Promise<void>;
  sends: string;
  /** The tap is the last on its screen: this button goes away with it. */
  closes?: string;
}
const all = async (code: string, message: phone.Message) => {
  for (const id of OTHERS) await tell(code, id, message);
};
const asks = (type: string) => (code: string) =>
  tell(code, "p0", { type, targetPlayerId: ME });
const flogged = async (code: string) => {
  await tell(code, "p0", { type: "FLOGGING_REQUEST", targetPlayerId: "p1" });
  await tell(code, "p1", {
    type: "FLOGGING_CONFIRMATION_RESPONSE",
    hostId: "p0",
    confirmed: true,
  });
};
const ritual = async (code: string) => {
  await tell(code, "p1", { type: "START_CONVERSION", initiatorId: "p1" });
  await all(code, { type: "RESPOND_CONVERSION", accept: true });
};
const search = async (code: string) => {
  await tell(code, "p1", {
    type: "START_CULT_CABIN_SEARCH",
    initiatorId: "p1",
  });
  for (const [i, role] of ["CAPTAIN", "NAVIGATOR", "LIEUTENANT"].entries())
    await tell(code, OTHERS[i], { type: "CLAIM_CULT_CABIN_SEARCH_ROLE", role });
  for (const id of ["p3", "p4"])
    await tell(code, id, {
      type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
      role: "CREW",
    });
};
const stash = async (code: string) => {
  await tell(code, "p1", { type: "START_CULT_GUNS_STASH", initiatorId: "p1" });
  await all(code, { type: "CONFIRM_CULT_GUNS_STASH_READY" });
};
const picking = async (code: string) => {
  await tell(code, "p0", { type: "BACK_TO_LOBBY" });
  await tell(code, "p0", { type: "START_GAME" });
};
const choose = (title: string) => async () => {
  await press(title);
  await pick("p1");
};
const request = (title: string, submit: string) => async () => {
  await choose(title)();
  await press(submit);
};
const push = (name: string | RegExp) => () => press(name);
const first = /^A\./;

const TAPS: Record<string, Tap> = {
  "leave the lobby": {
    as: "guest",
    before: async (code) => tell(code, "p0", { type: "BACK_TO_LOBBY" }),
    tap: push("Abandon Ship"),
    sends: "LEAVE_LOBBY",
  },
  "save a profile": {
    as: "guest",
    before: async (code) => {
      await tell(code, "p0", { type: "BACK_TO_LOBBY" });
      await press("Edit Identity");
      await phone.type("#display-name", "Mo");
    },
    tap: push("Save Profile"),
    sends: "UPDATE_PROFILE",
    closes: "Save Profile",
  },
  start: {
    as: "host",
    tap: push("Start Voyage"),
    sends: "START_GAME",
  },
  kick: { as: "host", tap: push("Remove player"), sends: "KICK_PLAYER" },
  "deal by hand": {
    as: "host",
    tap: push("Manual"),
    sends: "SET_ROLE_DISTRIBUTION_MODE",
  },
  "set role counts": {
    as: "host",
    tap: () => phone.type('input[aria-label="Sailor"]', "2"),
    sends: "SET_ROLE_COUNTS",
  },
  "reset role counts": {
    as: "host",
    before: () => phone.type('input[aria-label="Sailor"]', "2"),
    tap: push("Reset to automatic defaults"),
    sends: "RESET_ROLE_COUNTS",
  },
  "add a bot": {
    as: "host",
    tap: () => use((game) => void game.addBotPlayer()),
    sends: "ADD_BOT",
  },
  "leave the voyage": {
    as: "guest",
    before: push("End Session?"),
    tap: push("Leave"),
    sends: "LEAVE_LOBBY",
  },
  "deny command": {
    as: "guest",
    before: push("Denial of Command?"),
    tap: push("Yes, I Deny Command"),
    sends: "DENIAL_OF_COMMAND",
    closes: "Yes, I Deny Command",
  },
  "reset the game": {
    as: "host",
    before: async () => {
      await press("Start Voyage");
      await press("Reset Game?");
    },
    tap: push("Reset Game?"),
    sends: "RESET_GAME",
  },
  "back to the lobby": {
    as: "host",
    before: async () => {
      await press("Start Voyage");
      await press("Back to Lobby?");
    },
    tap: push("Confirm"),
    sends: "BACK_TO_LOBBY",
  },
  "ask to search": {
    as: "guest",
    before: choose("Cabin Search"),
    tap: push("Confirm Search"),
    sends: "CABIN_SEARCH_REQUEST",
  },
  "allow a search": {
    as: "guest",
    before: asks("CABIN_SEARCH_REQUEST"),
    tap: push("Accept"),
    sends: "CABIN_SEARCH_RESPONSE",
  },
  "decline a search": {
    as: "guest",
    before: asks("CABIN_SEARCH_REQUEST"),
    tap: push("Decline"),
    sends: "CABIN_SEARCH_RESPONSE",
  },
  "call off a search": {
    as: "host",
    before: async () => {
      await press("Start Voyage");
      await request("Cabin Search", "Confirm Search")();
    },
    tap: push("Cancel Search"),
    sends: "CANCEL_REMOVAL_REQUEST",
  },
  "ask to flog": {
    as: "host",
    before: async () => {
      await press("Start Voyage");
      await choose("Flogging")();
    },
    tap: push("Flog Player"),
    sends: "FLOGGING_REQUEST",
  },
  "accept a flogging": {
    as: "guest",
    before: asks("FLOGGING_REQUEST"),
    tap: push("Accept"),
    sends: "FLOGGING_CONFIRMATION_RESPONSE",
  },
  "call off a flogging": {
    as: "host",
    before: async () => {
      await press("Start Voyage");
      await request("Flogging", "Flog Player")();
    },
    tap: push("Cancel Request"),
    sends: "CANCEL_REMOVAL_REQUEST",
  },
  "ask to feed": {
    as: "guest",
    before: choose("Feed the Kraken"),
    tap: push("Feed to Kraken"),
    sends: "FEED_THE_KRAKEN_REQUEST",
  },
  "accept to be fed": {
    as: "guest",
    before: asks("FEED_THE_KRAKEN_REQUEST"),
    tap: push("Accept Fate"),
    sends: "FEED_THE_KRAKEN_RESPONSE",
  },
  "call off a feeding": {
    as: "guest",
    before: request("Feed the Kraken", "Feed to Kraken"),
    tap: push("Cancel Request"),
    sends: "CANCEL_REMOVAL_REQUEST",
  },
  "ask to silence": {
    as: "guest",
    before: choose("Off with the Tongue"),
    tap: push("Silence Sailor"),
    sends: "OFF_WITH_TONGUE_REQUEST",
  },
  "accept to be silenced": {
    as: "guest",
    before: asks("OFF_WITH_TONGUE_REQUEST"),
    tap: push("Accept"),
    sends: "OFF_WITH_TONGUE_RESPONSE",
  },
  "call off a silencing": {
    as: "guest",
    before: request("Off with the Tongue", "Silence Sailor"),
    tap: push("Cancel Request"),
    sends: "CANCEL_REMOVAL_REQUEST",
  },
  "call off another's request": {
    as: "host",
    before: async (code) => {
      await press("Start Voyage");
      await tell(code, "p0", {
        type: "OFF_WITH_TONGUE_REQUEST",
        targetPlayerId: "p1",
      });
    },
    tap: push(/^Call off the request/),
    sends: "CANCEL_REMOVAL_REQUEST",
  },
  "start a ritual": {
    as: "guest",
    tap: push("Conversion to Cult"),
    sends: "START_CONVERSION",
  },
  // A result waits to be read under each of the three rituals.
  "accept a ritual": {
    as: "guest",
    before: async (code) => {
      await flogged(code);
      await ritual(code);
    },
    tap: push("Accepted"),
    sends: "RESPOND_CONVERSION",
  },
  "refuse a ritual": {
    as: "guest",
    before: ritual,
    tap: push("Cancel"),
    sends: "RESPOND_CONVERSION",
  },
  "answer the ritual's quiz": {
    as: "guest",
    before: async (code) => {
      await ritual(code);
      await press("Accepted");
    },
    tap: push(first),
    sends: "SUBMIT_CONVERSION_ACTION",
  },
  "choose a convert": {
    as: "leader",
    before: async (code) => {
      await ritual(code);
      await press("Accepted");
    },
    tap: () => pick("p1"),
    sends: "SUBMIT_CONVERSION_ACTION",
  },
  "start a cult search": {
    as: "guest",
    tap: push("Cult Cabin Search"),
    sends: "START_CULT_CABIN_SEARCH",
  },
  "claim a post": {
    as: "guest",
    before: async (code) => {
      await flogged(code);
      await search(code);
    },
    tap: push("Crew Member"),
    sends: "CLAIM_CULT_CABIN_SEARCH_ROLE",
  },
  "cancel a cult search": {
    as: "guest",
    before: search,
    tap: push("Cancel"),
    sends: "CANCEL_CULT_CABIN_SEARCH",
  },
  "answer the search's quiz": {
    as: "guest",
    before: async (code) => {
      await search(code);
      await press("Crew Member");
    },
    tap: push(first),
    sends: "SUBMIT_CULT_CABIN_SEARCH_ACTION",
  },
  "start a stash": {
    as: "guest",
    tap: push("Cult's Guns Stash"),
    sends: "START_CULT_GUNS_STASH",
  },
  "be ready for a stash": {
    as: "guest",
    before: async (code) => {
      await flogged(code);
      await stash(code);
    },
    tap: push("I'm Ready"),
    sends: "CONFIRM_CULT_GUNS_STASH_READY",
  },
  "cancel a stash": {
    as: "guest",
    before: stash,
    tap: push("Cancel"),
    sends: "CANCEL_CULT_GUNS_STASH",
  },
  "answer the stash's quiz": {
    as: "guest",
    before: async (code) => {
      await stash(code);
      await press("I'm Ready");
    },
    tap: push(first),
    sends: "SUBMIT_CULT_GUNS_STASH_ACTION",
  },
  "deal a gun": {
    as: "leader",
    before: async (code) => {
      await stash(code);
      await press("I'm Ready");
    },
    tap: push(/^$/),
    sends: "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION",
  },
  "pick a role": {
    as: "guest",
    before: picking,
    tap: push(/^Sailor/),
    sends: "SELECT_ROLE",
  },
  "confirm a role": {
    as: "guest",
    before: async (code) => {
      await picking(code);
      await press(/^Sailor/);
    },
    tap: push("Confirm"),
    sends: "CONFIRM_ROLE",
  },
  "cancel the picking": {
    as: "guest",
    before: picking,
    tap: push("Cancel"),
    sends: "CANCEL_ROLE_SELECTION",
  },
};
interface Press {
  tap: string;
  away: boolean;
}

// --- Taps: driver -----------------------------------------------------------

/** Seats me in a voyage of six with the role I need, or in a lobby I host. */
async function sit(as: Tap["as"]) {
  if (as === "host") {
    await phone.load("/en/identify?next=create");
    await press("Save Profile");
    await phone.pass(200);
    const code = phone.mine().lobby?.code as string;
    for (const id of OTHERS)
      await tell(code, id, phone.enter("JOIN_LOBBY", id, `Player ${id}`));
    return code;
  }
  const [code] = CODES;
  const mine = as === "leader" ? "CULT_LEADER" : "SAILOR";
  const rest = [
    "SAILOR",
    "SAILOR",
    "SAILOR",
    "PIRATE",
    "PIRATE",
    "CULT_LEADER",
  ];
  rest.splice(rest.indexOf(mine), 1);
  await phone.scan(code);
  await tell(code, "p0", {
    type: "SET_ROLE_DISTRIBUTION_MODE",
    mode: "manual",
  });
  await tell(code, "p0", { type: "START_GAME" });
  await use((game) => void game.selectRole(mine));
  await use((game) => void game.confirmRole());
  for (const [i, id] of OTHERS.entries()) {
    await tell(code, id, { type: "SELECT_ROLE", role: rest[i] });
    await tell(code, id, { type: "CONFIRM_ROLE" });
  }
  return code;
}

oracleProperty<Press, string[]>({
  id: "taps-while-away",
  owns: ["app/context/seat.ts#send"],
  law: {
    statement:
      "For every tap made while the phone is disconnected, nothing changes on the phone or at the table, then or once it is back.",
    authority: `${by}a tap made while the phone is disconnected, Leave included, is ignored.`,
    limits:
      "Every control that asks the table for something, one tap each. A phone counts as disconnected once its socket has closed.",
  },
  histories: {
    enumerated: Object.keys(TAPS).flatMap((tap) => [
      { tap, away: true },
      { tap, away: false },
    ]),
    states: ["away", "connected"],
    measured: [],
  },
  label: ({ tap, away }) => `${tap}${away ? " while away" : ""}`,
  reached: ({ away }) => [away ? "away" : "connected"],
  // While away nothing changes. A connected phone's tap reaches the table and
  // closes the screen it finishes, or the control would prove nothing.
  model: ({ tap, away }) => {
    const { sends, closes } = TAPS[tap];
    return away ? [] : [sends, ...(closes ? [`closes ${closes}`] : [])];
  },
  driver: ({ tap: name, away }, observe) =>
    phone.withPhone([CODES[0]], observe, async () => {
      const { as, before, tap, sends, closes } = TAPS[name];
      const code = await sit(as);
      await before?.(code);
      if (!away) {
        phone.arrived();
        await tap();
        const outcome = phone.arrived();
        if (closes && !phone.texts().includes(closes))
          outcome.push(`closes ${closes}`);
        observe("outcome", outcome);
        return;
      }
      const table = () => {
        const { value, context } = phone.at(code);
        return JSON.stringify([value, context]);
      };
      const was = table();
      phone.arrived();
      await phone.drop();
      const mine = phone.everything();
      await tap();
      const now = phone.everything();
      const changed = Object.keys(now).filter(
        (part) => now[part] !== mine[part],
      );
      await phone.back();
      if (table() !== was) changed.push("table");
      if (phone.arrived().includes(sends)) changed.push("sent late");
      observe("outcome", changed);
    }),
  check: (_, trace, expected) =>
    check("taps-while-away", trace, "outcome", [expected]),
  calibrations: [
    {
      name: "a tap that changed the phone",
      law: "taps-while-away",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((item) =>
          item.checkpoint === "outcome" ? { ...item, value: ["screen"] } : item,
        ),
    },
  ],
});

// --- Seat: histories --------------------------------------------------------

type Code = (typeof CODES)[number];
const STEPS = {
  "scan AAAAAA": 2,
  "scan BBBBBB": 2,
  "lost AAAAAA": 1, // scans, and the network goes before the join arrives
  "lost BBBBBB": 1,
  "kick AAAAAA": 3, // the host removes me
  "kick BBBBBB": 2,
  "other AAAAAA": 1, // the host removes someone else, who joins again
  "start AAAAAA": 1,
  "end AAAAAA": 1, // back to the lobby
  "drop -": 3,
  "back -": 2,
  "reopen -": 2,
  "leave -": 1,
  "tab -": 1, // leaves in another tab
} as const;
type Step = keyof typeof STEPS;

// Every history begins by scanning AAAAAA.
const steps = fc.array(
  fc.oneof(
    ...(Object.keys(STEPS) as Step[]).map((step) => ({
      weight: STEPS[step],
      arbitrary: fc.constant(step),
    })),
  ),
  { maxLength: 7 },
);
const journeys: Record<string, Step[]> = {
  "kicked awake": ["kick AAAAAA"],
  "kicked asleep": ["drop -", "kick AAAAAA", "back -"],
  "kicked and reopened": ["drop -", "kick AAAAAA", "reopen -"],
  "kicked before a voyage": ["drop -", "kick AAAAAA", "start AAAAAA", "back -"],
  "joined again": ["kick AAAAAA", "scan AAAAAA", "drop -", "back -"],
  "joined again asleep": ["drop -", "kick AAAAAA", "scan AAAAAA", "reopen -"],
  "kicked then moved": ["drop -", "kick AAAAAA", "scan BBBBBB"],
  moved: ["scan BBBBBB", "reopen -"],
  "moved mid-voyage": ["start AAAAAA", "scan BBBBBB"],
  // The host removes me just before I give up that seat for another.
  "kicked behind": ["lost BBBBBB", "kick AAAAAA", "back -"],
  "join lost": ["lost BBBBBB", "back -"],
  "turned away": ["kick AAAAAA", "start AAAAAA", "scan AAAAAA"],
  "someone else": ["other AAAAAA", "drop -", "other AAAAAA", "back -"],
  left: ["leave -", "scan AAAAAA"],
  "left elsewhere": ["tab -"],
  "through a voyage": ["start AAAAAA", "reopen -", "end AAAAAA", "kick AAAAAA"],
};

// --- Seat: model ------------------------------------------------------------

interface Look {
  notice: boolean;
  /** The lobby in which the phone shows me a seat. */
  lobby: Code | null;
  /** The lobbies that have a seat of mine. */
  seats: Code[];
}
function walk(history: readonly Step[]) {
  const seats = new Set<Code>();
  const kicked = new Set<Code>();
  const playing = new Set<Code>();
  let lobby: Code | null = null;
  let shown = false; // the phone has seen its seat there
  let notice = false;
  let online = true;
  const looks: Look[] = [];
  const reached = new Set<string>();
  // Whoever joins a lobby gives up the other: the one-lobby oracle's law.
  const sit = (at: Code) => {
    seats.clear();
    seats.add(at);
  };
  // A phone whose join was lost asks again, by itself, once it is connected.
  const ask = () => {
    if (!lobby || seats.has(lobby) || kicked.has(lobby)) return;
    reached.add("join lost");
    if (playing.has(lobby)) lobby = null;
    else sit(lobby);
  };
  // A connected phone learns at once that its seat is gone.
  const learn = (how: string) => {
    if (!online) return;
    ask();
    shown = lobby !== null;
    if (!lobby || seats.has(lobby)) return;
    notice = true;
    reached.add(`kicked ${how}`);
    if (playing.has(lobby)) reached.add("kicked before a voyage");
    lobby = null;
  };
  const scan = (at: Code, lost = false) => {
    ask();
    const from = lobby;
    online = !lost;
    notice = false;
    lobby = null;
    shown = !lost;
    if (lost) {
      lobby = at;
      return;
    }
    if (!seats.has(at) && playing.has(at)) {
      reached.add("turned away");
      return;
    }
    if (kicked.has(at))
      reached.add(from === at ? "joined again asleep" : "joined again");
    if (from && from !== at) {
      reached.add(!seats.has(from) ? "kicked then moved" : "moved");
      if (playing.has(from)) reached.add("moved mid-voyage");
    }
    sit(at);
    kicked.delete(at);
    lobby = at;
  };
  scan("AAAAAA");
  for (const step of history) {
    const [act, where] = step.split(" ") as [string, Code];
    if (act === "scan" || act === "lost") scan(where, act === "lost");
    if (act === "kick" && seats.has(where) && !playing.has(where)) {
      seats.delete(where);
      kicked.add(where);
      if (lobby !== where) reached.add("kicked behind");
      learn("awake");
    }
    if (act === "other" && !playing.has(where)) reached.add("someone else");
    if (act === "start") playing.add(where);
    if (act === "end") {
      if (playing.has(where) && lobby === where)
        reached.add("through a voyage");
      playing.delete(where);
    }
    if (act === "drop") online = false;
    if (act !== "back" && act !== "leave" && act !== "tab") {
      if (act === "reopen") {
        online = true;
        notice = false;
        learn("and reopened");
      }
    } else {
      online = true;
      learn("asleep");
      if (act !== "back" && lobby) {
        reached.add(act === "leave" ? "left" : "left elsewhere");
        seats.delete(lobby);
        lobby = null;
      }
    }
    looks.push({
      notice,
      lobby: shown ? lobby : null,
      seats: CODES.filter((code) => seats.has(code)),
    });
  }
  return { looks, reached: [...reached] };
}

// --- Seat: driver -----------------------------------------------------------

function journey(
  history: readonly Step[],
  observe: (checkpoint: string, value: unknown) => void,
) {
  return phone.withPhone([...CODES], observe, async () => {
    const lobby = () => {
      const shown = phone.mine().lobby;
      return shown?.players.some((p) => p.id === ME) ? shown.code : null;
    };
    const host = (at: string, message: phone.Message) =>
      tell(at, "p0", message);
    await phone.scan("AAAAAA");
    for (const step of history) {
      const [act, at] = step.split(" ");
      if (act === "scan" || act === "lost") {
        await phone.back();
        await phone.scan(at, act === "lost");
      } else if (act === "kick")
        await host(at, { type: "KICK_PLAYER", targetPlayerId: ME });
      else if (act === "other") {
        await host(at, { type: "KICK_PLAYER", targetPlayerId: "p1" });
        await tell(at, "p1", phone.enter("JOIN_LOBBY", "p1", "Player p1"));
      } else if (act === "start") await host(at, { type: "START_GAME" });
      else if (act === "end") await host(at, { type: "BACK_TO_LOBBY" });
      else if (act === "drop") await phone.drop();
      else if (act === "reopen") {
        await phone.shut();
        await phone.back();
        await phone.load(window.location.pathname);
      } else {
        await phone.back();
        const inside = lobby();
        if (act === "leave" && inside) {
          if (phone.mine().lobby?.status === "PLAYING") {
            await press("End Session?");
            await press("Leave");
          } else await press("Abandon Ship");
        } else if (act === "tab" && inside) {
          await tell(inside, ME, {
            ...phone.enter("JOIN_LOBBY", ME, phone.MY_NAME),
            returning: true,
          });
          await tell(inside, ME, { type: "LEAVE_LOBBY" });
        }
        await phone.pass(200);
      }
      const notice = phone.texts().includes(NOTICE);
      observe("notice", notice);
      observe("home", {
        page: window.location.pathname,
        notice,
        asked: phone.asked(),
      });
      observe("seat", { lobby: lobby(), seats: CODES.filter(phone.seated) });
    }
  });
}

// What each law says of the phone after a step. Where a phone goes is said
// only of one that has learned that the host removed its player.
const says: Record<"notice" | "home" | "seat", (look: Look) => unknown> = {
  notice: ({ notice }) => notice,
  home: ({ notice }) =>
    notice ? { page: "/en/", notice, asked: false } : undefined,
  seat: ({ lobby, seats }) => ({ lobby, seats }),
};

for (const [id, at, statement, authority, limits, wrong] of [
  [
    "removed-notice",
    "notice",
    'For every phone, "You were removed from the lobby by the host" appears only when the host removed that player from the lobby they are in, and a kicked player sees it once the phone is connected.',
    `${by}the notice appears only when the host removed that player from the lobby they are in. e2e/kick_player.spec.ts: a kicked player sees it.`,
    "One phone and two lobbies. A lobby left in another tab is left while this tab is connected.",
    false,
  ],
  [
    "removed-goes-home",
    "home",
    "For every player the host removes, the phone goes to the home page and shows the notice, without asking first.",
    `${by}a removed player's phone goes to the home page and shows the notice, without asking first.`,
    "One phone and two lobbies, in English. Every browser is taken to ask when the page objects to leaving, and the player to stay. Whether it asks a player who left the lobby in another tab is not said.",
    { page: "/en/lobby", notice: false, asked: true },
  ],
  [
    "kicked-stays-out",
    "seat",
    "For every kicked player, reconnecting or reopening the app never gives the seat back; only joining again does.",
    `${by}reconnecting or reopening the app never gives a kicked player the seat back; only joining again does.`,
    "One phone and two lobbies. Scanning the code or typing it is joining again.",
    { lobby: null, seats: ["AAAAAA"] },
  ],
] as const)
  oracleProperty<Step[], Look[]>({
    id,
    owns: [
      "app/context/seat.ts#readSeat",
      "party/machine/gameMachine.ts#addPlayer",
      "party/machine/gameMachine.ts#kickPlayer",
    ],
    law: { statement, authority, limits },
    histories: {
      arbitrary: steps,
      runs: 25,
      fixedSeeds: [1212],
      bases: 1,
      states: Object.keys(journeys),
      constructed: Object.entries(journeys).map(([name, value]) => ({
        name,
        enters: [name],
        build: (): Step[] => value,
      })),
    },
    model: (history) => walk(history).looks,
    reached: (history) => walk(history).reached,
    driver: journey,
    check: (_, trace, looks) => {
      const expected = looks.map(says[at]);
      let step = 0;
      const judged = trace.filter(
        (item) => item.checkpoint !== at || expected[step++] !== undefined,
      );
      return check(
        id,
        judged,
        at,
        expected.filter((value) => value !== undefined),
      );
    },
    calibrations: calibration(id, "kicked asleep", at, wrong),
  });
