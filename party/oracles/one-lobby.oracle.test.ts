/**
 * This oracle owns what becomes of a player's seat, and of the crew they
 * leave behind, when they join or create another lobby: the old seat goes,
 * and somebody who is there hosts.
 *
 * ```ts
 * host("AAAAAA"); scan("BBBBBB") // → a seat in BBBBBB, none in AAAAAA, where p0 hosts now
 * scan("AAAAAA"); create() // → a seat in the new lobby only
 * scan("AAAAAA"); scan("ZZZZZZ") // → still in AAAAAA: there is no ZZZZZZ
 * scan("AAAAAA"); scan("BBBBBB"); cancel() // → still in AAAAAA
 * ```
 *
 * Why is it not enough that the old seat shows Offline? A player who scans
 * another code says no goodbye. Their old crew kept a host who was never
 * coming back, and only a host starts a voyage or removes a player.
 *
 * For every lobby a player joins or creates, they give up their seat in any
 * other lobby, and hosting passes on as if they had left. Decision by Tuomas
 * Ukkola (GitHub toumas), 2026-12-27. Joining is done once the table seats
 * the player: a code that leads nowhere, a voyage that takes nobody in and a
 * Cancel give up nothing.
 *
 * The model is the one lobby that seats the player, and who hosts the first
 * one: the player until they leave, then p0, the next in order. The driver
 * joins and creates on the app's own pages, in the same tab or a new one,
 * with a network that may lose the request for a while or a tab that falls
 * asleep with it, and reads every table after each step, a quarter of a minute
 * later. At the end the sleeping tabs wake: only the last thing the player
 * asked for still counts.
 *
 * Limits: the phone reaches the server again within that time. Up to five
 * steps. Who hosts next is the host oracle's.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, OTHERS, press, tell } = phone;
const LAW = "one-lobby";
const FIRST = "AAAAAA";
const PLACES = ["first", "BBBBBB", "CCCCCC", "nowhere", "new"] as const;

// --- Histories --------------------------------------------------------------

interface Step {
  to: (typeof PLACES)[number];
  /** Or the tab falls asleep before its request gets out, until the end. */
  join: "arrives" | "is late" | "is cancelled" | "sleeps";
  newTab: boolean;
}
interface History {
  as: "guest" | "host" | "sailor";
  steps: Step[];
}
const arbitrary: fc.Arbitrary<History> = fc.record({
  as: fc.constantFrom("guest", "host", "sailor"),
  steps: fc.array(
    fc.record({
      to: fc.constantFrom(...PLACES),
      join: fc.constantFrom(
        "arrives",
        "arrives",
        "is late",
        "is cancelled",
        "sleeps",
      ),
      newTab: fc.boolean(),
    }),
    { minLength: 1, maxLength: 5 },
  ) as fc.Arbitrary<Step[]>,
});
const go = (
  to: Step["to"],
  join: Step["join"] = "arrives",
  newTab = false,
): Step => ({ to, join, newTab });
const cases: Record<string, History> = {
  "host joins": { as: "host", steps: [go("BBBBBB")] },
  "host creates": { as: "host", steps: [go("new")] },
  "host joins in a new tab": {
    as: "host",
    steps: [go("BBBBBB", "arrives", true)],
  },
  "guest creates": { as: "guest", steps: [go("new")] },
  "sailor creates": { as: "sailor", steps: [go("new")] },
  "wakes up in it": { as: "host", steps: [go("BBBBBB", "sleeps")] },
  "wakes up too late": {
    as: "host",
    steps: [go("BBBBBB", "sleeps"), go("CCCCCC"), go("nowhere")],
  },
  "guest joins": { as: "guest", steps: [go("BBBBBB")] },
  "sailor joins": { as: "sailor", steps: [go("BBBBBB")] },
  "joins late": { as: "host", steps: [go("BBBBBB", "is late")] },
  "goes nowhere": { as: "host", steps: [go("nowhere")] },
  "goes nowhere, then joins": {
    as: "host",
    steps: [go("nowhere"), go("BBBBBB")],
  },
  "cancels, then joins": {
    as: "host",
    steps: [go("BBBBBB", "is cancelled"), go("CCCCCC")],
  },
  "comes back": { as: "host", steps: [go("BBBBBB"), go("first")] },
  "turned away": { as: "sailor", steps: [go("BBBBBB"), go("first")] },
  "stays put": { as: "host", steps: [go("first")] },
};

// --- Model ------------------------------------------------------------------

interface Look {
  /** Where the player has a seat; "new 1" is the first they created. */
  seats: string[];
  /** Who hosts the first lobby. */
  host: string;
}
function walk({ as, steps }: History) {
  let seat = "first";
  let host = as === "host" ? ME : "p0";
  let created = 0;
  const looks: Look[] = [];
  const reached = new Set<string>();
  let before = "";
  /**
   * What a sleeping tab asks for. The next page that the player opens asks for
   * it too, as after a reload.
   */
  let asked = "";
  let isLate = false;
  const look = () => {
    if (seat !== "first") host = "p0";
    looks.push({ seats: seat ? [seat] : [], host });
  };
  for (const { to, join, newTab } of steps) {
    const at = to === "new" ? `new ${++created}` : to;
    if (asked) {
      isLate = true;
      seat = asked;
      if (seat !== "first") host = "p0";
    }
    const isClosed =
      to === "nowhere" || (at === "first" && as === "sailor" && seat !== at);
    asked = join === "sleeps" && !isClosed ? at : "";
    if (join === "sleeps") {
      look();
      continue;
    }
    if (at === "first" && isClosed) reached.add("turned away");
    if (to === "nowhere") {
      reached.add("goes nowhere");
      before = "goes nowhere, then joins";
    } else if (join === "is cancelled") {
      // A Cancel gives up a seat that the player had in that very lobby.
      if (seat === at) seat = "";
      before = seat ? "cancels, then joins" : "";
    } else if (!isClosed) {
      if (seat === "first" && at !== "first") {
        const how = to === "new" ? "creates" : "joins";
        reached.add(`${as} ${how}`);
        if (newTab && as === "host" && how === "joins")
          reached.add("host joins in a new tab");
        if (join === "is late") reached.add("joins late");
        if (before) reached.add(before);
      }
      if (at === "first")
        reached.add(seat === "first" ? "stays put" : "comes back");
      seat = at;
      before = "";
    }
    look();
  }
  if (asked) {
    if (seat === "first" && asked !== seat) reached.add("wakes up in it");
    seat = asked;
  } else if (isLate && seat) reached.add("wakes up too late");
  look();
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([FIRST, "BBBBBB", "CCCCCC"], observe, async () => {
    const create = async (join: Step["join"]) => {
      await phone.load("/en/identify?next=create");
      await save(join);
      return localStorage.getItem("kraken_lobby_code") as string;
    };
    const save = async (join: Step["join"]) => {
      if (join !== "arrives") await phone.drop();
      await press("Save Profile");
    };
    let first = FIRST;
    if (h.as === "host") {
      first = await create("arrives");
      for (const id of OTHERS)
        await tell(first, id, phone.enter("JOIN_LOBBY", id, `Player ${id}`));
    } else await phone.scan(first);
    if (h.as === "sailor") await tell(first, "p0", { type: "START_GAME" });

    const codes = new Map([
      ["first", first],
      ["BBBBBB", "BBBBBB"],
      ["CCCCCC", "CCCCCC"],
    ]);
    const look = () => {
      const { players } = phone.at(first).context;
      observe("look", {
        seats: [...codes].filter(([, c]) => phone.seated(c)).map(([n]) => n),
        host: players.find((p) => p.isHost)?.id,
      });
    };
    const asleep: ReturnType<typeof phone.open>[] = [];
    let created = 0;
    for (const { to, join, newTab } of h.steps) {
      const tab = newTab || join === "sleeps" ? phone.open() : null;
      if (to === "new") codes.set(`new ${++created}`, await create(join));
      else {
        const code = codes.get(to) ?? "ZZZZZZ";
        await phone.load(`/en/identify?next=join&code=${code}`);
        await save(join);
      }
      await phone.pass(100);
      if (join === "is cancelled") await press("Cancel");
      if (tab && join === "sleeps") {
        await phone.sleep(tab, false);
        asleep.push(tab);
        phone.open();
      }
      await phone.back();
      look();
    }
    for (const tab of asleep) await phone.wake(tab);
    await phone.back();
    look();
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Look[]>({
  id: LAW,
  owns: ["app/context/leaving.ts", "app/context/seat.ts#request"],
  law: {
    statement:
      "For every lobby a player joins or creates, they give up their seat in any other lobby, and hosting passes on as if they had left.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: a player who joins or creates a lobby gives up their seat in any other, and hosting passes on as if they had left.",
    limits:
      "The phone reaches the server again within twelve seconds. Up to five steps.",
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
  check: (_, trace, looks) => check(LAW, trace, "look", looks),
  calibrations: calibration(LAW, "host joins", "look", {
    seats: ["first", "BBBBBB"],
    host: ME,
  }),
});
