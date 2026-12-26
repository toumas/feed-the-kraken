/**
 * This oracle owns how secret roles are counted and dealt: the role counts
 * the lobby shows as the crew changes, who hosts and when the host's Start
 * begins the voyage, the automatic deal, and a fresh start for every voyage.
 * It owns the lobby's count and seat actions in party/machine/gameMachine.ts
 * and the table and shuffle in app/utils/role-utils.ts and shuffle.ts.
 *
 * ```ts
 * lobby of 8, counts untouched // → { SAILOR: 4, PIRATE: 3, CULT_LEADER: 1, CULTIST: 0 }
 * actor.send({ type: "START_GAME", playerId: host })
 *   // → every seat a different player with one role; the roles are the counts shown; the Captain is a seat
 *   // → stays in the lobby unless 5 or more seats and the counts add up to them
 *   // → nothing of an earlier voyage: no action used, no status, every seat in the game
 * edited counts with no Sailor, then a player leaves // → one Pirate fewer
 * five-seat lobbies // → 2 Sailors and 2 Pirates in 3 of 5, as the rulebook's bags give
 * ```
 *
 * Why can three bots break the deal? The deal hands out roles by seat ID. If
 * two seats share an ID, they share one role, and the voyage can start with
 * no Cult Leader. A bot is named after the first free ID, never the clock.
 *
 * Three parts decide the roles. The counts: the rulebook's table until the
 * host edits them, the host's numbers after, which then follow the crew. The
 * seats: players in join order, the first one hosting. The deal: the counts
 * shuffled into the seats and a Captain drawn among them.
 *
 * For every lobby size whose counts the host has not edited, the counts are
 * the rulebook's Team Compositions Overview for 5 to 11 players, and above
 * that the 12-player composition with a Cultist added at 21, 31, … and each
 * other seat a Pirate, then a Sailor, in turn (app/utils/role-utils.ts);
 * under five seats, a Cult Leader and Sailors. With five seats, either "3
 * Sailors, 1 Pirate" or "2 Sailors, 2 Pirates", the second in 3 of 5 lobbies
 * ("prepare bags with 3 Sailor and 2 Pirate faction chips … remove a random
 * bag"). For every join, leave, kick or bot after the host edited the counts,
 * a new seat adds a Sailor and a lost seat takes a Sailor, else a Pirate, else
 * a Cultist; the host's own edit with one Cult Leader and whole non-negative
 * numbers replaces the counts, nobody else's does, and the host's reset
 * brings back the table. In a voyage the counts stay as dealt, and follow
 * those who left once the crew is back in the lobby (Decision by Tuomas
 * Ukkola, GitHub toumas, 2026-12-26: "Team Composition shows the roles as
 * dealt, whoever leaves"). For every START_GAME, the voyage starts exactly when
 * the host sends it, the lobby has at least five seats, and the counts add up
 * to them, and it deals as the host last chose, manually or automatically.
 * Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: a message that names
 * no distribution mode leaves the mode as it was. For every lobby and voyage, every seat is a different player, a
 * bot is named Bot n after its ID bot-n, the creator hosts (the next player
 * when the host leaves), each seat is dealt one role, the roles are the
 * counts shown, and the Captain is a seat. For every lobby of five or more,
 * each seat gets each role with its share of the counts, and is Captain with
 * probability 1 / seats. For every start, automatic or manual, nothing of an earlier
 * voyage carries over, and the host's RESET_GAME brings back that start's
 * roles and Captain, with every seat back in the game as it was dealt.
 * Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: these laws,
 * approved as proposed. Decisions by the same, 2026-12-19: five-seat odds
 * follow the rulebook's bags; a lost seat takes a Pirate once no Sailor is
 * left; under five seats a Cult Leader and Sailors; a new voyage starts fresh
 * and a reset puts the voyage back as it started (its deal, every seat back
 * in the game, nothing else kept); the
 * next seat hosts when the host leaves (2026-12-24, GitHub toumas: past
 * offline phones and bots, the host oracle's law); bots are named after
 * their IDs.
 *
 * The model replays the plan's seats, mode, counts and phase, with the table
 * written from the rulebook, and predicts every lobby the driver records. It
 * holds no deal: the deal and the reset are judged against the counts and
 * the deal production showed at that start. The driver runs the real machine
 * with Math.random from the history's seed and Date.now held still until a
 * tick, so bots can be added in one millisecond. A voyage may flog, deny
 * command, lose a seat, reset and go back to the lobby, so the next start
 * follows a played one. The fairness law deals one lobby 1,200 times and
 * compares each seat's tallies, and with five seats the share of two-Pirate
 * lobbies, with the counts within five standard deviations.
 *
 * Limits: every phone is online, and the host leaves only when the next seat
 * is a player; the host oracle owns who hosts past offline phones and bots. Edited counts with no Sailor, Pirate or
 * Cultist to take stay as they are. An emptied lobby's counts are not
 * judged: nobody holds a seat to see them. A manual start is checked at the
 * gate only; the manual deal is the selection oracle's. In a voyage only a
 * flogging and a denial of command are played.
 */
import {
  differs,
  type GeneratedHistories,
  type Observation,
  oracleProperty,
  pass,
  type Verdict,
} from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { createActor, SimulatedClock } from "xstate";
import type { Role, RoleCounts } from "../../app/types";
import { gameMachine } from "../machine/gameMachine";
import type { GameContext } from "../machine/types";
import { calibration, check, histories, id, join, seeded } from "./voyage";

const ROLES: Role[] = ["SAILOR", "PIRATE", "CULT_LEADER", "CULTIST"];
const roleCounts = (s: number, p: number, c: number): RoleCounts => ({
  SAILOR: s,
  PIRATE: p,
  CULT_LEADER: 1,
  CULTIST: c,
});
const decided =
  "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: approved as proposed. ";
const decision = "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-19: ";

// The rulebook's Team Compositions Overview (Rules_FtK_21-06-01, setting up
// the game) for 5 to 11 players; 5 has the two compositions of its 5 player
// rules. 12 is the base app/utils/role-utils.ts names for larger crews.
const TABLE: Record<number, [number, number, number][]> = {
  5: [
    [3, 1, 0],
    [2, 2, 0],
  ],
  6: [[3, 2, 0]],
  7: [[4, 2, 0]],
  8: [[4, 3, 0]],
  9: [[5, 3, 0]],
  10: [[5, 4, 0]],
  11: [[5, 4, 1]],
  12: [[6, 4, 1]],
};

/** The compositions the table allows for n seats; null for an empty lobby. */
function table(n: number): RoleCounts[] | null {
  if (n === 0) return null;
  // Under five: a Cult Leader and Sailors (decision, 2026-12-19).
  if (n < 5) return [roleCounts(n - 1, 0, 0)];
  const rows = TABLE[n];
  if (rows) return rows.map(([s, p, c]) => roleCounts(s, p, c));
  // Seat by seat past twelve: a Cultist at 21, 31, …; every other seat is a
  // Pirate, then a Sailor, in turn.
  let [s, p, c, extra] = [6, 4, 1, 0];
  for (let seat = 13; seat <= n; seat++) {
    if (seat % 10 === 1) c++;
    else if (++extra % 2 === 1) p++;
    else s++;
  }
  return [roleCounts(s, p, c)];
}

// An edit is four whole non-negative numbers, one per role, with one Cult
// Leader; null, a missing role or a field beside the four is no such edit.
const valid = (c: unknown): c is RoleCounts =>
  typeof c === "object" &&
  c !== null &&
  Object.keys(c).length === ROLES.length &&
  (c as RoleCounts).CULT_LEADER === 1 &&
  ROLES.every(
    (r) => Number.isInteger((c as RoleCounts)[r]) && (c as RoleCounts)[r] >= 0,
  );
const total = (c: RoleCounts) => ROLES.reduce((sum, r) => sum + c[r], 0);

// --- Histories -------------------------------------------------------------

// "gone" is a player who left or was kicked: their phone keeps its seat on
// the server until it closes, so it can still send.
type By = "host" | "guest" | "gone";
const by = fc.constantFrom<By>("host", "guest", "gone");
const amount = fc.oneof(
  { weight: 8, arbitrary: fc.integer({ min: 0, max: 6 }) },
  { weight: 1, arbitrary: fc.constantFrom(-1, 1.5) },
);
// What a faulty phone may send for the mode: nothing, or no mode at all.
const NOT_MODES = [undefined, null, "", "Manual", "toString", 0, true];
const seat = fc.nat(30);
const act = fc.oneof(
  { weight: 4, arbitrary: fc.record({ k: fc.constant("join" as const) }) },
  fc.record({ k: fc.constant("rejoin" as const), seat }),
  {
    weight: 3,
    arbitrary: fc.record({ k: fc.constant("leave" as const), seat }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ k: fc.constant("kick" as const), by, seat }),
  },
  { weight: 3, arbitrary: fc.record({ k: fc.constant("bot" as const), by }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("tick" as const) }) },
  {
    weight: 3,
    arbitrary: fc.record({
      k: fc.constant("set" as const),
      by,
      // fit: the Sailors fill the seats the other numbers leave.
      fit: fc.boolean(),
      sailors: amount,
      pirates: amount,
      leaders: fc.constantFrom(1, 0, 2),
      cultists: amount,
      shape: fc.constantFrom("numbers", "numbers", "null", "missing", "extra"),
    }),
  },
  fc.record({ k: fc.constant("reset" as const), by }),
  fc.record({
    k: fc.constant("mode" as const),
    by,
    mode: fc.oneof(
      { weight: 3, arbitrary: fc.constantFrom("manual", "automatic") },
      { weight: 1, arbitrary: fc.constantFrom(...NOT_MODES) },
    ),
  }),
  { weight: 3, arbitrary: fc.record({ k: fc.constant("start" as const), by }) },
  // In a voyage: a flogging the target accepts, a denial of command, the
  // host's RESET_GAME and Back to Lobby.
  fc.record({ k: fc.constant("flog" as const), seat, target: seat }),
  fc.record({ k: fc.constant("deny" as const), seat }),
  // A conversion ritual the Cult Leader starts, everyone joins and the Cult
  // Leader ends by picking a seat, so a reset has a converted role to undo.
  fc.record({ k: fc.constant("ritual" as const), seat }),
  // A LEAVE_LOBBY for an ID no seat holds.
  fc.record({ k: fc.constant("stranger" as const) }),
  // In a manual deal, every seat picks a role of the counts and confirms.
  { weight: 2, arbitrary: fc.record({ k: fc.constant("confirm" as const) }) },
  // A voyage worn down: every action used, every count up, every status
  // open and every seat but the host's out, converted-proof, marked and
  // silenced, restored from a snapshot the way the server restores a room.
  fc.record({ k: fc.constant("wear" as const) }),
  fc.record({ k: fc.constant("restart" as const), by }),
  { weight: 2, arbitrary: fc.record({ k: fc.constant("back" as const), by }) },
);
type Act = typeof act extends fc.Arbitrary<infer T> ? T : never;
const arbitrary = fc.record({
  seed: fc.integer(),
  size: fc.integer({ min: 1, max: 24 }),
  acts: fc.array(act, { maxLength: 12, size: "max" }),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;

// A seat as both sides see it: its ID and whether it is a bot. Every target
// is chosen from the seats as they stand, the same way in the model and the
// driver, so a lawful run sends the same events the model replays.
type Seat = { id: string; bot: boolean };
const humans = (seats: Seat[]) => seats.flatMap((s, i) => (s.bot ? [] : [i]));
// The sender's seat, or -1 for a player who is no longer at the table.
const sender = (seats: Seat[], b: By) =>
  b === "gone"
    ? -1
    : b === "guest"
      ? (humans(seats).find((i) => i > 0) ?? 0)
      : 0;
// Anyone may leave, the host only when the next seat is a player or none.
const leaver = (seats: Seat[], n: number) => {
  const may = humans(seats).filter(
    (i) => i > 0 || seats.length === 1 || !seats[1].bot,
  );
  return may.length ? may[n % may.length] : null;
};
const pick = (seats: Seat[], n: number) => {
  const h = humans(seats);
  return h.length ? h[n % h.length] : null;
};
// Any seat, the host's included.
const kicked = (seats: Seat[], n: number) =>
  seats.length === 0 ? null : n % seats.length;
function edit(a: Extract<Act, { k: "set" }>, seats: number): unknown {
  const counts = a.fit
    ? roleCounts(seats - 1 - a.pirates - a.cultists, a.pirates, a.cultists)
    : {
        SAILOR: a.sailors,
        PIRATE: a.pirates,
        CULT_LEADER: a.leaders,
        CULTIST: a.cultists,
      };
  const { CULTIST: _, ...missing } = counts;
  return {
    numbers: counts,
    null: null,
    missing,
    extra: { ...counts, CAPTAIN: 1 },
  }[a.shape];
}

// --- Model -----------------------------------------------------------------

type Phase = "lobby" | "selection" | "playing" | "empty";
type Expected = {
  // Per recorded lobby: the counts the table allows (null: not judged), the
  // host's counts (null: not edited), the customized mark, the phase, and
  // the seats' IDs and names in order, the first hosting.
  steps: {
    table: RoleCounts[] | null;
    edited: RoleCounts | null;
    customized: boolean;
    phase: Phase;
    seats: { id: string; name: string }[];
    /** The counts are those of the lobby recorded before. */
    kept: boolean;
  }[];
  // How many voyages start automatically, and how many resets follow one.
  starts: number;
  resets: number;
  reach: string[];
};

function model({ size, acts }: History): Expected {
  const seats: (Seat & { name: string })[] = Array.from(
    { length: size },
    (_, i) => ({ id: id(i), name: id(i), bot: false }),
  );
  let joined = size;
  let edited: RoleCounts | null = null;
  let manual = false;
  // The host sent something that is no mode.
  let noMode = false;
  let phase: Phase = "lobby";
  let starts = 0;
  let resets = 0;
  let played = false;
  let botsSinceTick = 0;
  const reach = new Set<string>();
  const steps: Expected["steps"] = [];
  // Edited counts follow the crew: a new seat adds a Sailor
  // (gameMachine.test.ts, "should adjust custom Sailor counts when players
  // join or leave"); a lost seat takes a Sailor, else a Pirate, else a
  // Cultist (decision, 2026-12-19).
  const follow = (delta: 1 | -1) => {
    if (!edited) return;
    const c = { ...edited };
    if (delta === 1) c.SAILOR++;
    else {
      const role = (["SAILOR", "PIRATE", "CULTIST"] as const).find(
        (r) => c[r] > 0,
      );
      reach.add(
        role === "SAILOR"
          ? "countsFollow"
          : role
            ? "noSailorLeft"
            : "nothingLeft",
      );
      if (role) c[role]--;
    }
    edited = c;
  };
  // How many were dealt a role in this voyage; the counts stay theirs until
  // the crew is back in the lobby.
  let dealt = 0;
  const lose = (at: number) => {
    seats.splice(at, 1);
    if (phase !== "playing") follow(-1);
  };
  let kept = false;
  const record = () => {
    const n = seats.length;
    const t = edited || n === 0 ? null : table(phase === "playing" ? dealt : n);
    if (t && t.length > 1) reach.add("five");
    if (t && n > 20) reach.add("large");
    if (t && n < 5) reach.add("small");
    steps.push({
      table: t,
      edited: n === 0 ? null : edited,
      customized: edited !== null,
      phase,
      seats: seats.map(({ id, name }) => ({ id, name })),
      kept: kept || phase === "playing",
    });
    kept = false;
  };
  record();
  for (const a of acts) {
    if (
      phase === "empty" ||
      (phase === "selection" && a.k !== "confirm" && a.k !== "leave")
    )
      break;
    const lobby = phase === "lobby";
    switch (a.k) {
      case "join":
        if (!lobby) break;
        seats.push({ id: id(joined), name: id(joined), bot: false });
        joined++;
        follow(1);
        break;
      case "leave": {
        const at = leaver(seats, a.seat);
        if (at === null) break;
        if (at === 0) reach.add(seats.length === 1 ? "emptied" : "hostLeaves");
        lose(at);
        if (seats.length === 0) phase = "empty";
        // One player fewer cannot pick the roles: back to the lobby.
        if (phase === "selection") {
          phase = "lobby";
          reach.add("leftPicking");
        }
        break;
      }
      case "kick": {
        const at = kicked(seats, a.seat);
        if (!lobby || at === null) break;
        if (at === 0 && seats.length === 1) reach.add("loneKick");
        // Only the host kicks, and never the host.
        if (sender(seats, a.by) === 0 && at !== 0) lose(at);
        else reach.add("refused");
        break;
      }
      case "bot":
        if (!lobby) break;
        if (sender(seats, a.by) === 0) {
          // A bot takes the first bot-n no seat holds, named Bot n.
          let n = 1;
          while (seats.some((s) => s.id === `bot-${n}`)) n++;
          seats.push({ id: `bot-${n}`, name: `Bot ${n}`, bot: true });
          if (++botsSinceTick > 1) reach.add("botsInOneMs");
          follow(1);
        } else reach.add("refused");
        break;
      case "tick":
        botsSinceTick = 0;
        break;
      case "set":
        if (!lobby) break;
        if (sender(seats, a.by) === 0) {
          const c = edit(a, seats.length);
          if (valid(c)) edited = { ...c };
          else reach.add("refused");
        } else reach.add("refused");
        break;
      case "reset":
        if (!lobby) break;
        if (sender(seats, a.by) === 0) {
          if (edited) reach.add("reset");
          edited = null;
        } else reach.add("refused");
        break;
      case "mode":
        if (!lobby) break;
        if (sender(seats, a.by) !== 0) reach.add("refused");
        else if (a.mode === "manual" || a.mode === "automatic")
          manual = a.mode === "manual";
        else noMode = true;
        break;
      case "start": {
        if (!lobby) break;
        const n = seats.length;
        const c = edited ?? table(n)?.[0];
        if (sender(seats, a.by) !== 0) reach.add("refused");
        else if (n < 5 || !c || total(c) !== n) reach.add("blocked");
        else {
          phase = manual ? "selection" : "playing";
          dealt = n;
          if (noMode) reach.add(manual ? "noModeManual" : "noMode");
          if (manual) reach.add("manual");
          else {
            starts++;
            reach.add(played ? "fresh" : "dealt");
            if (seats.some((s) => s.bot)) reach.add("botDealt");
          }
        }
        break;
      }
      // The host's RESET_GAME in a voyage; a guest's is the identity oracle's.
      case "restart":
        if (!lobby && sender(seats, a.by) === 0) {
          resets++;
          reach.add("restart");
        }
        break;
      case "back":
        if (!lobby && sender(seats, a.by) === 0) {
          phase = "lobby";
          played = true;
          reach.add(seats.length < dealt ? "backWithFewer" : "backTogether");
          kept = seats.length === dealt;
          for (let gone = seats.length; gone < dealt; gone++) follow(-1);
        }
        break;
      // Flogging, denial and rituals change what a voyage holds, not the
      // lobby; a stranger's leave changes nothing.
      case "rejoin":
      case "flog":
      case "deny":
      case "stranger":
        break;
      case "ritual":
        if (!lobby) reach.add("ritual");
        break;
      case "wear":
        if (phase === "playing") reach.add("worn");
        break;
      case "confirm":
        if (phase === "selection") {
          phase = "playing";
          starts++;
          reach.add("manualDealt");
        }
        break;
    }
    record();
  }
  return { steps, starts, resets, reach: [...reach] };
}

// --- Driver ----------------------------------------------------------------

type Actor = ReturnType<typeof createActor<typeof gameMachine>>;
type Observe = (checkpoint: string, value: unknown) => void;

function lobby(
  seed: number,
  size: number,
  observe: Observe,
  run: (
    actor: Actor,
    tick: () => void,
    clock: SimulatedClock,
    wear: () => void,
  ) => void,
) {
  let now = 1_800_000_000_000;
  const timers = new SimulatedClock();
  const random = vi.spyOn(Math, "random").mockImplementation(seeded(seed));
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const watch = (a: Actor) => {
    a.subscribe({ error: (error) => observe("error", String(error)) });
    return a;
  };
  let current = watch(createActor(gameMachine, { clock: timers }));
  // The actor the history drives, the restored one after a wear.
  const actor = new Proxy(current, {
    get: (_, key) => {
      const value = Reflect.get(current, key, current);
      return typeof value === "function" ? value.bind(current) : value;
    },
  });
  const wear = () => {
    const saved = current.getPersistedSnapshot() as Persisted;
    const open = { state: "COMPLETED" } as never;
    const c = saved.context;
    const context: GameContext = {
      ...c,
      isFloggingUsed: true,
      isGunsStashUsed: true,
      isCultCabinSearchUsed: true,
      isOffWithTongueUsed: true,
      conversionCount: 1,
      feedTheKrakenCount: 1,
      cabinSearchCount: 1,
      convertedPlayerIds: c.players.filter((p) => !p.isHost).map((p) => p.id),
      conversionStatus: open,
      cabinSearchStatus: open,
      captainCabinSearchStatus: open,
      gunsStashStatus: open,
      floggingStatus: open,
      feedTheKrakenStatus: open,
      offWithTongueStatus: open,
      players: c.players.map((p) =>
        p.isHost
          ? p
          : {
              ...p,
              isEliminated: true,
              isUnconvertible: true,
              notRole: "PIRATE",
              hasTongue: false,
            },
      ),
    };
    current.stop();
    current = watch(
      createActor(gameMachine, {
        clock: timers,
        snapshot: { ...saved, context } as Persisted,
      }),
    );
    current.start();
  };
  try {
    actor.start();
    actor.send({ ...join(id(0)), type: "CREATE_LOBBY", code: "TEST" });
    for (let i = 1; i < size; i++) actor.send(join(id(i)));
    run(
      actor,
      () => {
        now += 1;
      },
      timers,
      wear,
    );
  } catch (error) {
    observe("error", String(error));
  } finally {
    current.stop();
    clock.mockRestore();
    random.mockRestore();
  }
}

type Persisted = ReturnType<Actor["getPersistedSnapshot"]> & {
  context: GameContext;
};

const phaseOf = (actor: Actor) => {
  const s = actor.getSnapshot();
  if (s.matches({ lobby: "waiting" })) return "lobby";
  if (s.matches({ lobby: "empty" })) return "empty";
  if (s.matches({ playing: "roleSelection" })) return "selection";
  if (s.matches({ playing: "idle" })) return "playing";
  return JSON.stringify(s.value);
};

// What a voyage holds that the next one must not inherit.
function voyageState(actor: Actor) {
  const c = actor.getSnapshot().context;
  return {
    used: [
      c.isFloggingUsed,
      c.isGunsStashUsed,
      c.isCultCabinSearchUsed,
      c.isOffWithTongueUsed,
    ],
    counts: [c.conversionCount, c.feedTheKrakenCount, c.cabinSearchCount],
    converted: c.convertedPlayerIds,
    statuses: [
      c.conversionStatus,
      c.cabinSearchStatus,
      c.captainCabinSearchStatus,
      c.gunsStashStatus,
      c.floggingStatus,
      c.feedTheKrakenStatus,
      c.offWithTongueStatus,
    ].map((x) => x ?? null),
    seats: c.players.map((p) => [
      p.isEliminated,
      p.isUnconvertible,
      p.notRole ?? null,
      p.hasTongue,
    ]),
  };
}

function driver(h: History, observe: Observe) {
  lobby(h.seed, h.size, observe, (actor, tick, timers, wear) => {
    const players = () => actor.getSnapshot().context.players;
    const seats = (): Seat[] =>
      players().map((p) => ({ id: p.id, bot: p.id.startsWith("bot-") }));
    const send = (event: Parameters<Actor["send"]>[0]) => actor.send(event);
    let joined = h.size;
    // Players who left or were kicked, in order.
    const gone: string[] = [];
    const record = () => {
      const c = actor.getSnapshot().context;
      observe("lobby", {
        phase: phaseOf(actor),
        seats: players().map((p) => ({ id: p.id, name: p.name })),
        hosts: players().flatMap((p, i) => (p.isHost ? [i] : [])),
        counts: { ...c.roleCounts },
        customized: c.roleCountsCustomized === true,
      });
    };
    record();
    for (const a of h.acts) {
      const before = phaseOf(actor);
      if (
        before !== "lobby" &&
        before !== "playing" &&
        !(before === "selection" && (a.k === "confirm" || a.k === "leave"))
      )
        break;
      const now = seats();
      const from =
        "by" in a
          ? a.by === "gone"
            ? gone.at(-1)
            : now[sender(now, a.by)]?.id
          : undefined;
      switch (a.k) {
        case "join":
          if (before === "lobby") send(join(id(joined++)));
          break;
        case "rejoin": {
          const at = pick(now, a.seat);
          if (at !== null) send(join(now[at].id));
          break;
        }
        case "leave": {
          const at = leaver(now, a.seat);
          if (at !== null) {
            send({ type: "LEAVE_LOBBY", playerId: now[at].id });
            gone.push(now[at].id);
          }
          break;
        }
        case "kick": {
          const at = kicked(now, a.seat);
          if (at !== null && from) {
            send({
              type: "KICK_PLAYER",
              playerId: from,
              targetPlayerId: now[at].id,
            });
            if (!seats().some((p) => p.id === now[at].id))
              gone.push(now[at].id);
          }
          break;
        }
        case "bot":
          if (from) send({ type: "ADD_BOT", playerId: from });
          break;
        case "tick":
          tick();
          break;
        case "set":
          if (from)
            send({
              type: "SET_ROLE_COUNTS",
              playerId: from,
              counts: edit(a, now.length) as RoleCounts,
            });
          break;
        case "reset":
          if (from) send({ type: "RESET_ROLE_COUNTS", playerId: from });
          break;
        case "mode":
          if (from)
            send({
              type: "SET_ROLE_DISTRIBUTION_MODE",
              playerId: from,
              mode: a.mode as "manual",
            });
          break;
        case "start":
          if (from) send({ type: "START_GAME", playerId: from });
          break;
        case "flog": {
          const asker = pick(now, a.seat);
          const target = pick(now, a.target);
          if (asker === null || target === null) break;
          send({
            type: "FLOGGING_REQUEST",
            playerId: now[asker].id,
            targetPlayerId: now[target].id,
          });
          send({
            type: "FLOGGING_CONFIRMATION_RESPONSE",
            playerId: now[target].id,
            hostId: now[asker].id,
            confirmed: true,
          });
          break;
        }
        case "stranger":
          send({ type: "LEAVE_LOBBY", playerId: "stranger" });
          break;
        case "wear":
          if (before === "playing") wear();
          break;
        case "confirm": {
          if (before !== "selection") break;
          const c = actor.getSnapshot().context;
          const deck = ROLES.flatMap((r) =>
            Array<Role>(c.roleCounts[r]).fill(r),
          );
          const turn = Math.abs(h.seed) % deck.length;
          now.forEach((p, i) => {
            const role = deck[(i + turn) % deck.length];
            send({ type: "SELECT_ROLE", playerId: p.id, role });
            send({ type: "CONFIRM_ROLE", playerId: p.id });
          });
          break;
        }
        case "ritual": {
          const c = actor.getSnapshot().context;
          const leader = now.find(
            (p) => c.assignments?.[p.id] === "CULT_LEADER",
          );
          const at = pick(now, a.seat);
          if (before !== "playing" || !leader || at === null) break;
          send({ type: "START_CONVERSION", initiatorId: leader.id });
          for (const p of now)
            if (p.id !== leader.id)
              send({
                type: "RESPOND_CONVERSION",
                playerId: p.id,
                accept: true,
              });
          send({
            type: "SUBMIT_CONVERSION_ACTION",
            playerId: leader.id,
            action: "PICK_PLAYER",
            targetId: now[at].id,
          });
          timers.increment(31_000);
          break;
        }
        case "deny": {
          const at = pick(now, a.seat);
          if (at !== null)
            send({ type: "DENIAL_OF_COMMAND", playerId: now[at].id });
          break;
        }
        case "restart":
          if (from) send({ type: "RESET_GAME", playerId: from });
          if (before === "playing" && sender(now, a.by) === 0) {
            const c = actor.getSnapshot().context;
            observe("reset", {
              assignments: { ...c.assignments },
              originalRoles: { ...c.originalRoles },
              captain: c.captainId ?? null,
              voyage: voyageState(actor),
            });
          }
          break;
        case "back":
          if (from) send({ type: "BACK_TO_LOBBY", playerId: from });
          break;
      }
      record();
      if (before !== "playing" && phaseOf(actor) === "playing") {
        const c = actor.getSnapshot().context;
        const ids = players().map((p) => p.id);
        observe("deal", {
          ids,
          roles: ids.map((p) => c.assignments?.[p] ?? null),
          assignments: { ...c.assignments },
          originalRoles: { ...c.originalRoles },
          captain: c.captainId ?? null,
          counts: { ...c.roleCounts },
          voyage: voyageState(actor),
        });
      }
    }
  });
}

// --- Checks ----------------------------------------------------------------

type Lobby = {
  phase: string;
  seats: { id: string; name: string }[];
  hosts: number[];
  counts: RoleCounts;
  customized: boolean;
};
type Deal = {
  ids: string[];
  roles: (Role | null)[];
  assignments: Record<string, Role>;
  originalRoles: Record<string, Role>;
  captain: string | null;
  counts: RoleCounts;
  voyage: ReturnType<typeof voyageState>;
};
type Reset = {
  assignments: Record<string, Role>;
  originalRoles: Record<string, Role>;
  captain: string | null;
  voyage: ReturnType<typeof voyageState>;
};
const values = <T>(trace: readonly Observation[], checkpoint: string) =>
  trace.filter((x) => x.checkpoint === checkpoint).map((x) => x.value as T);
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const tally = (roles: (Role | null)[]) =>
  Object.fromEntries(
    ROLES.map((r) => [r, roles.filter((x) => x === r).length]),
  );

// Each lobby law compares one projection of every recorded lobby with the
// model's; null leaves a lobby unjudged.
type Project = (
  seen: Lobby | undefined,
  owed: Expected["steps"][number],
) => [unknown, unknown] | null;
const projections: Record<string, Project> = {
  // A table composition the model allows; with five seats, either one.
  "deal-table": (seen, owed) =>
    owed.table
      ? [
          seen?.counts,
          owed.table.find((c) => same(c, seen?.counts)) ?? owed.table,
        ]
      : null,
  "deal-follow": (seen, owed) =>
    owed.phase === "empty"
      ? null
      : [
          [seen?.customized, owed.edited ? seen?.counts : null],
          [owed.customized, owed.edited],
        ],
  "deal-gate": (seen, owed) => [seen?.phase, owed.phase],
  "deal-seats": (seen, owed) => [
    seen && [seen.seats, seen.hosts],
    [owed.seats, owed.seats.length ? [0] : []],
  ],
};

function judgeLobbies(
  law: string,
  trace: readonly Observation[],
  expected: Expected,
) {
  const seen = values<Lobby>(trace, "lobby");
  const project = projections[law];
  const actual: unknown[] = [seen.length];
  const owed: unknown[] = [expected.steps.length];
  expected.steps.forEach((step, i) => {
    if (law === "deal-follow" && step.kept) {
      actual.push(seen[i]?.counts);
      owed.push(seen[i - 1]?.counts);
    }
    const pair = project(seen[i], step);
    if (pair) {
      actual.push(pair[0]);
      owed.push(pair[1]);
    }
  });
  return differs("lobby", law, actual, owed);
}

// Every deal: each seat one role, the roles the counts shown, the Captain a seat.
function judgeDeals(trace: readonly Observation[], expected: Expected) {
  const deals = values<Deal>(trace, "deal");
  return differs(
    "deal",
    "deal-seats",
    [
      deals.length,
      ...deals.map((d) => [
        d.roles.every((r) => r !== null),
        tally(d.roles),
        d.captain !== null && d.ids.includes(d.captain),
        d.originalRoles,
      ]),
    ],
    [
      expected.starts,
      ...deals.map((d) => [true, d.counts, true, d.assignments]),
    ],
  );
}

const FRESH = (seats: number) => ({
  used: [false, false, false, false],
  counts: [0, 0, 0],
  converted: [],
  statuses: Array(7).fill(null),
  seats: Array.from({ length: seats }, () => [false, false, null, true]),
});

// Every start is fresh; every reset brings back the deal of its voyage.
function judgeFresh(trace: readonly Observation[], expected: Expected) {
  const actual: unknown[] = [];
  const owed: unknown[] = [];
  let last: Deal | undefined;
  let resets = 0;
  for (const { checkpoint, value } of trace) {
    if (checkpoint === "deal") {
      last = value as Deal;
      actual.push(last.voyage);
      owed.push(FRESH(last.ids.length));
    } else if (checkpoint === "reset") {
      resets++;
      const r = value as Reset;
      actual.push([r.assignments, r.originalRoles, r.captain, r.voyage]);
      owed.push(
        last
          ? [
              last.assignments,
              last.assignments,
              last.captain,
              FRESH(r.voyage.seats.length),
            ]
          : "a dealt voyage",
      );
    }
  }
  actual.push(resets);
  owed.push(expected.resets);
  return differs("deal", "deal-fresh", actual, owed);
}

function judge(law: string, trace: readonly Observation[], expected: Expected) {
  const errors = check(law, trace, "error", []);
  if (errors.kind !== "pass") return errors;
  if (law === "deal-fresh") return judgeFresh(trace, expected) ?? pass;
  return (
    judgeLobbies(law, trace, expected) ??
    (law === "deal-seats" ? judgeDeals(trace, expected) : undefined) ??
    pass
  );
}

const STATES = [
  "five",
  "large",
  "small",
  "countsFollow",
  "noSailorLeft",
  "nothingLeft",
  "reset",
  "refused",
  "loneKick",
  "noMode",
  "noModeManual",
  "blocked",
  "dealt",
  "fresh",
  "backWithFewer",
  "backTogether",
  "leftPicking",
  "restart",
  "ritual",
  "worn",
  "manual",
  "manualDealt",
  "hostLeaves",
  "emptied",
  "botDealt",
  "botsInOneMs",
] as const;
type State = (typeof STATES)[number];
const s = (k: Act["k"], extra: object = {}) => ({ k, ...extra }) as Act;
const host = { by: "host" };
const set = (
  who: By,
  fit: boolean,
  [sailors, pirates, leaders, cultists]: [number, number, number, number],
  shape: "numbers" | "null" | "missing" | "extra" = "numbers",
) => s("set", { by: who, fit, sailors, pirates, leaders, cultists, shape });
const cases: Record<State, History> = {
  worn: {
    seed: 18,
    size: 6,
    acts: [
      s("start", host),
      s("wear"),
      s("restart", host),
      s("wear"),
      s("back", host),
      s("start", host),
    ],
  },
  manualDealt: {
    seed: 17,
    size: 6,
    acts: [
      s("mode", { ...host, mode: "manual" }),
      s("start", host),
      s("confirm"),
      s("restart", host),
    ],
  },
  ritual: {
    seed: 16,
    size: 6,
    acts: [s("start", host), s("ritual", { seat: 3 }), s("restart", host)],
  },
  five: { seed: 1, size: 5, acts: [s("tick")] },
  large: { seed: 2, size: 21, acts: [s("join")] },
  small: { seed: 3, size: 2, acts: [s("join"), s("join")] },
  countsFollow: {
    seed: 3,
    size: 6,
    acts: [
      set("host", true, [0, 2, 1, 1]),
      s("join"),
      s("kick", { ...host, seat: 0 }),
      s("leave", { seat: 1 }),
    ],
  },
  noSailorLeft: {
    seed: 4,
    size: 6,
    acts: [set("host", true, [0, 4, 1, 1]), s("leave", { seat: 1 }), s("join")],
  },
  nothingLeft: {
    seed: 4,
    size: 3,
    acts: [
      set("host", false, [0, 0, 1, 1]),
      s("leave", { seat: 1 }),
      s("leave", { seat: 1 }),
    ],
  },
  reset: {
    seed: 5,
    size: 7,
    acts: [set("host", true, [0, 3, 1, 0]), s("reset", host)],
  },
  refused: {
    seed: 6,
    size: 6,
    acts: [
      set("guest", true, [0, 2, 1, 0]),
      set("host", false, [3, 1, 2, 0]),
      set("host", false, [3, 1.5, 1, 0]),
      set("host", true, [0, 2, 1, 0], "null"),
      set("host", true, [0, 2, 1, 0], "missing"),
      set("host", true, [0, 2, 1, 0], "extra"),
      s("kick", { by: "guest", seat: 1 }),
      s("bot", { by: "guest" }),
      set("host", true, [0, 2, 1, 0]),
      s("reset", { by: "guest" }),
      s("mode", { by: "guest", mode: "manual" }),
      s("start", { by: "guest" }),
    ],
  },
  // A guest who left, then the host alone kicking themselves.
  loneKick: {
    seed: 18,
    size: 2,
    acts: [
      s("leave", { seat: 1 }),
      s("kick", { by: "gone", seat: 0 }),
      s("bot", { by: "gone" }),
      s("kick", { ...host, seat: 0 }),
      s("join"),
    ],
  },
  blocked: {
    seed: 7,
    size: 6,
    acts: [
      set("host", false, [0, 0, 1, 0]),
      s("start", host),
      s("reset", host),
      s("leave", { seat: 1 }),
      s("leave", { seat: 1 }),
      s("start", host),
    ],
  },
  dealt: { seed: 8, size: 8, acts: [s("start", host)] },
  fresh: {
    seed: 12,
    size: 6,
    acts: [
      s("start", host),
      s("flog", { seat: 1, target: 2 }),
      s("deny", { seat: 3 }),
      s("leave", { seat: 4 }),
      s("back", host),
      s("join"),
      s("start", host),
    ],
  },
  // The seed's next five-seat bag would be the other one.
  backTogether: {
    seed: 3,
    size: 5,
    acts: [s("start", host), s("back", host), s("start", host)].concat([
      s("back", host),
      s("start", host),
      s("back", host),
    ]),
  },
  leftPicking: {
    seed: 20,
    size: 7,
    acts: [
      set("host", true, [0, 2, 1, 1]),
      s("mode", { ...host, mode: "manual" }),
      s("start", host),
      s("leave", { seat: 3 }),
      s("start", host),
      s("leave", { seat: 0 }),
    ],
  },
  backWithFewer: {
    seed: 19,
    size: 8,
    acts: [
      set("host", true, [0, 2, 1, 1]),
      s("start", host),
      s("leave", { seat: 4 }),
      s("leave", { seat: 2 }),
      s("back", host),
      s("start", host),
    ],
  },
  restart: {
    seed: 13,
    size: 7,
    acts: [
      s("start", host),
      s("ritual", { seat: 2 }),
      s("deny", { seat: 3 }),
      s("restart", { by: "guest" }),
      s("restart", host),
    ],
  },
  manual: {
    seed: 9,
    size: 6,
    // A guest's mode changes nothing: the host's manual start stands.
    acts: [
      s("mode", { ...host, mode: "manual" }),
      s("mode", { by: "guest", mode: "automatic" }),
      s("start", host),
    ],
  },
  hostLeaves: {
    seed: 14,
    size: 6,
    acts: [s("leave", { seat: 0 }), s("bot", host), s("start", host)],
  },
  emptied: {
    seed: 15,
    size: 1,
    acts: [s("stranger"), s("leave", { seat: 0 })],
  },
  botDealt: {
    seed: 10,
    size: 3,
    acts: [
      s("bot", host),
      s("tick"),
      s("bot", host),
      s("tick"),
      s("bot", host),
      s("kick", { ...host, seat: 2 }),
      s("bot", host),
      s("start", host),
    ],
  },
  // Something that is no mode leaves the mode, so Start still works.
  noMode: {
    seed: 12,
    size: 5,
    acts: [s("mode", { ...host, mode: null }), s("start", host)],
  },
  noModeManual: {
    seed: 13,
    size: 6,
    acts: [
      s("mode", { ...host, mode: "manual" }),
      s("mode", { ...host, mode: "Manual" }),
      s("start", host),
    ],
  },
  botsInOneMs: {
    seed: 11,
    size: 2,
    acts: [s("bot", host), s("bot", host), s("bot", host), s("start", host)],
  },
};

const LIMITS =
  "Every phone is online, and the host leaves only when the next seat is a player. Edited counts with nothing left to take stay. An emptied lobby's counts are not judged. A manual deal is driven only with picks that match the counts; its rounds are the selection oracle's. A voyage plays a flogging, a denial of command and a conversion ritual; other actions, counts and statuses are worn only by restoring a snapshot that has them all used, the way the server restores a room.";

const laws: [string, string, string, State, string, unknown][] = [
  [
    "deal-table",
    "For every lobby size whose counts the host has not edited, the counts are a Cult Leader and Sailors under 5 seats, the rulebook's table for 5 to 11 seats (either composition with 5), and above that the 12-seat composition with a Cultist added at 21, 31, … and each other seat a Pirate, then a Sailor, in turn.",
    `${decided}Rules_FtK_21-06-01, Team Compositions Overview and 5 Player Rules; app/utils/role-utils.ts, getDefaultRoleCountsForPlayerCount's comment. ${decision}a Cult Leader and Sailors under five seats.`,
    "large",
    "lobby",
    {
      phase: "lobby",
      seats: [],
      hosts: [],
      counts: roleCounts(9, 9, 2),
      customized: false,
    },
  ],
  [
    "deal-follow",
    "For every join, leave, kick or bot after the host edited the counts, a new seat adds a Sailor and a lost seat takes a Sailor, else a Pirate, else a Cultist; the host's edit with one Cult Leader and whole non-negative numbers replaces the counts, nobody else's does, and the host's reset brings back the table. In a voyage the counts stay as dealt; back in the lobby they follow those who left.",
    `${decided}party/machine/gameMachine.test.ts: "should adjust custom Sailor counts when players join or leave", "should reject role-count updates from non-host players", "should reject invalid role-count values", "should reset customized counts to the current player-count default". ${decision}a lost seat takes a Pirate once no Sailor is left. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: for every voyage, Team Composition shows the roles as dealt, whoever leaves.`,
    "countsFollow",
    "lobby",
    {
      phase: "lobby",
      seats: [],
      hosts: [],
      counts: roleCounts(2, 2, 1),
      customized: true,
    },
  ],
  [
    "deal-gate",
    "For every START_GAME, the voyage starts exactly when the host sends it, the lobby has at least five seats, and the counts add up to the seats, dealing as the host last chose, manual or automatic, whatever else was sent as the mode; the host's Back to Lobby returns to the lobby, and the last seat to leave empties it.",
    `${decided}party/machine/gameMachine.test.ts, "should reject invalid role-count values and block invalid totals"; app/components/LobbyView.tsx, canStart. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: a message that names no distribution mode leaves the mode as it was.`,
    "blocked",
    "lobby",
    {
      phase: "playing",
      seats: [],
      hosts: [],
      counts: roleCounts(0, 0, 0),
      customized: true,
    },
  ],
  [
    "deal-seats",
    "For every lobby and voyage, every seat is a different player, a bot is named Bot n after its ID bot-n, the creator hosts and the next player when the host leaves, each seat is dealt one role, the roles dealt are the counts shown, and the Captain is a seat.",
    `${decided}Rules_FtK_21-06-01: "distribute one to each player"; party/machine/roleAssignment.test.ts; gameMachine.test.ts, "should promote another player to host when host leaves during game". ${decision}bots are named after their IDs.`,
    "dealt",
    "lobby",
    {
      phase: "lobby",
      seats: [
        { id: "p0", name: "p0" },
        { id: "p0", name: "p0" },
      ],
      hosts: [0],
      counts: roleCounts(0, 0, 0),
      customized: false,
    },
  ],
  [
    "deal-fresh",
    "For every start, automatic or manual, nothing of an earlier voyage carries over: no action is used, every count is zero, no status is open, nobody is converted, and every seat is in the game with its tongue; for every RESET_GAME the host sends, the voyage is as it started: its roles and Captain, every seat back in the game as dealt, and nothing else of the voyage kept.",
    `${decision}a new voyage starts fresh, a reset brings back its deal, and a reset puts the voyage back as it started: every seat back in the game as dealt, and nothing else of the voyage kept (gameMachine.ts: beginVoyage, resetVoyage).`,
    "restart",
    "reset",
    {
      assignments: {},
      originalRoles: {},
      captain: null,
      voyage: FRESH(0),
    },
  ],
];

for (const [law, statement, authority, wrongFor, at, wrong] of laws) {
  oracleProperty<History, Expected>({
    id: law,
    owns: [
      "party/machine/gameMachine.ts#gameMachine",
      "app/utils/role-utils.ts#getDefaultRoleCountsForPlayerCount",
      "app/utils/role-utils.ts#getShuffledRolesForRoleCounts",
      "party/machine/gameMachine.ts#getRoleCountsForNextPlayerCount",
      "party/machine/gameMachine.ts#seat",
      "party/machine/gameMachine.ts#unseat",
      "party/machine/gameMachine.ts#walkOut",
      "party/machine/gameMachine.ts#leavePicks",
      "party/machine/gameMachine.ts#endVoyage",
      "party/machine/gameMachine.ts#seatBot",
      "party/machine/gameMachine.ts#tableRoleCounts",
      "party/machine/gameMachine.ts#canSetRoleCounts",
      "party/machine/gameMachine.ts#canSetMode",
      "party/machine/gameMachine.ts#canKickPlayer",
      "party/machine/gameMachine.ts#canStart",
      "party/machine/gameMachine.ts#canStartManual",
      "party/machine/gameMachine.ts#canStartAutomatic",
      "party/machine/gameMachine.ts#lastPlayerLeaving",
      "party/machine/gameMachine.ts#dealRoles",
      "party/machine/gameMachine.ts#dealSelectedRoles",
      "party/machine/gameMachine.ts#beginVoyage",
      "party/machine/gameMachine.ts#resetVoyage",
      "party/machine/gameMachine.ts#freshSeat",
      "party/machine/gameMachine.ts#VOYAGE_START",
    ],
    law: { statement, authority, limits: LIMITS },
    histories: histories(arbitrary, cases),
    model,
    reached: (_, __, expected) => expected.reach,
    driver,
    check: (_, trace, expected): Verdict => judge(law, trace, expected),
    calibrations: calibration(law, wrongFor, at, wrong),
  });
}

// --- Fairness --------------------------------------------------------------

const DEALS = 1200;
const fairArbitrary = fc.record({
  seed: fc.integer(),
  seats: fc.integer({ min: 5, max: 14 }),
  edited: fc.boolean(),
  pirates: fc.integer({ min: 0, max: 3 }),
  cultists: fc.integer({ min: 0, max: 1 }),
});
type Fair = typeof fairArbitrary extends fc.Arbitrary<infer T> ? T : never;
// The table's compositions with their odds: with five seats, the rulebook's
// bags remove a Sailor in 3 of 5 lobbies, leaving 2 Sailors and 2 Pirates.
const fairCounts = (h: Fair): [RoleCounts, number][] => {
  if (h.edited)
    return [
      [
        roleCounts(h.seats - 1 - h.pirates - h.cultists, h.pirates, h.cultists),
        1,
      ],
    ];
  if (h.seats === 5)
    return [
      [roleCounts(3, 1, 0), 2 / 5],
      [roleCounts(2, 2, 0), 3 / 5],
    ];
  return [[(table(h.seats) as RoleCounts[])[0], 1]];
};
const fairCases: Record<"table" | "edited" | "fiveSeats", Fair> = {
  table: { seed: 21, seats: 6, edited: false, pirates: 0, cultists: 0 },
  edited: { seed: 22, seats: 9, edited: true, pirates: 3, cultists: 1 },
  fiveSeats: { seed: 23, seats: 5, edited: false, pirates: 0, cultists: 0 },
};
const fairHistories: GeneratedHistories<Fair> = {
  ...histories(fairArbitrary, fairCases),
  runs: 4,
};
type Fairness = {
  share: Record<Role, number>;
  captain: number;
  twoPirates: number | null;
};

oracleProperty<Fair, Fairness>({
  id: "deal-fair",
  owns: [
    "party/machine/gameMachine.ts#gameMachine",
    "app/utils/role-utils.ts#getDefaultRoleCountsForPlayerCount",
    "app/utils/role-utils.ts#getShuffledRolesForRoleCounts",
    "app/utils/shuffle.ts#shuffle",
    "party/machine/gameMachine.ts#dealRoles",
    "party/machine/gameMachine.ts#beginVoyage",
  ],
  law: {
    statement:
      "For every lobby of five or more seats, each seat gets each role with its share of the counts, and is Captain with probability 1 / seats; with five seats and the table's counts, 2 Sailors and 2 Pirates come in 3 of 5 lobbies.",
    authority: `${decided}Rules_FtK_21-06-01: "Shuffle the bags and distribute one to each player"; the Captain card is shuffled among the dealt cards. ${decision}five-seat odds follow the rulebook's 5 Player Rules, "prepare bags with 3 Sailor and 2 Pirate faction chips … remove a random bag".`,
    limits: `Judged over ${DEALS} deals per lobby, each share within five standard deviations.`,
  },
  histories: fairHistories,
  // The shuffle stops before the first seat, which could only swap with
  // itself: a draw that changes no deal's odds. The bound holds that saving.
  work: { ratio: 1 },
  reached: (h) => [h.edited ? "edited" : h.seats === 5 ? "fiveSeats" : "table"],
  model: (h) => {
    const mix = fairCounts(h);
    const share = (r: Role) =>
      mix.reduce((sum, [c, odds]) => sum + (odds * c[r]) / h.seats, 0);
    return {
      share: Object.fromEntries(ROLES.map((r) => [r, share(r)])) as Record<
        Role,
        number
      >,
      captain: 1 / h.seats,
      twoPirates: !h.edited && h.seats === 5 ? 3 / 5 : null,
    };
  },
  driver(h, observe) {
    const rolesBySeat = Array.from({ length: h.seats }, () =>
      Object.fromEntries(ROLES.map((r) => [r, 0])),
    );
    const captains = Array.from({ length: h.seats }, () => 0);
    let twoPirates = 0;
    const random = seeded(h.seed);
    for (let d = 0; d < DEALS; d++) {
      lobby(random() * 2 ** 32, h.seats, observe, (actor) => {
        if (h.edited)
          actor.send({
            type: "SET_ROLE_COUNTS",
            playerId: id(0),
            counts: fairCounts(h)[0][0],
          });
        actor.send({ type: "START_GAME", playerId: id(0) });
        const c = actor.getSnapshot().context;
        if (c.roleCounts.PIRATE === 2) twoPirates++;
        c.players.forEach((p, i) => {
          const role = c.assignments?.[p.id];
          if (role) rolesBySeat[i][role]++;
          if (p.id === c.captainId) captains[i]++;
        });
      });
    }
    observe("tallies", { rolesBySeat, captains, twoPirates });
  },
  check: (_, trace, expected) => {
    const errors = check("deal-fair", trace, "error", []);
    if (errors.kind !== "pass") return errors;
    const [t] = values<{
      rolesBySeat: Record<Role, number>[];
      captains: number[];
      twoPirates: number;
    }>(trace, "tallies");
    const within = (count: number, p: number) =>
      Math.abs(count / DEALS - p) <=
      5 * Math.sqrt((p * (1 - p)) / DEALS) + 1 / DEALS;
    const off = t
      ? [
          ...t.rolesBySeat.flatMap((seat, i) =>
            ROLES.filter((r) => !within(seat[r], expected.share[r])).map(
              (r) => `seat ${i} ${r} ${seat[r] / DEALS}`,
            ),
          ),
          ...t.captains.flatMap((n, i) =>
            within(n, expected.captain)
              ? []
              : [`seat ${i} Captain ${n / DEALS}`],
          ),
          ...(expected.twoPirates === null ||
          within(t.twoPirates, expected.twoPirates)
            ? []
            : [`two Pirates ${t.twoPirates / DEALS}`]),
        ]
      : ["no tallies"];
    return differs("tallies", "deal-fair", off, []) ?? pass;
  },
  calibrations: calibration("deal-fair", "table", "tallies", {
    rolesBySeat: Array.from({ length: 6 }, () => ({
      SAILOR: DEALS,
      PIRATE: 0,
      CULT_LEADER: 0,
      CULTIST: 0,
    })),
    captains: [DEALS, 0, 0, 0, 0, 0],
    twoPirates: 0,
  }),
});
