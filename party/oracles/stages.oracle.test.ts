/**
 * This oracle owns the lobby a new host finds in a room that was used before.
 * It is checked on the whole game after a new lobby is created, and owns the
 * machine's first state in party/machine/gameMachine.ts.
 *
 * ```ts
 * actor.send({ type: "CREATE_LOBBY", playerId: "q0", code: "NEW" }) // → q0 alone, automatic roles, the table's counts, whatever the room was used for
 * ```
 *
 * What does a host find who creates a lobby where another table chose manual
 * roles and left? The seats are gone, so nobody can see that the mode is
 * still manual, until Start asks everyone to pick a role.
 *
 * For every room, however it was used before, the next lobby created there is
 * the same as one in a new room: automatic mode, the table's role counts, and
 * only its creator seated (Decision by Tuomas Ukkola, GitHub tuk-solita,
 * 2026-12-20: "the next player to create a lobby there gets a fresh one";
 * GitHub toumas, 2026-12-24: the mode included).
 *
 * The model is one lobby, written out in full, that depends on nothing but
 * the creator and the code. Its histories send any message of a lobby or a
 * voyage in any order, then everyone leaves. The driver loads the machine
 * itself, so a definition that cannot be created shows as a throw.
 *
 * Limits: bots hold a room open like players, so an empty room is one they
 * have left too.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { createActor, SimulatedClock } from "xstate";
import type { GameContext, GameEvent } from "../machine/types";
import { actorFailure, calibration, check, histories, id, join } from "./parts";

const APPROVED = "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: ";
const STRANGER = "q0";

// --- Driver parts -----------------------------------------------------------

type Machine = typeof import("../machine/gameMachine").gameMachine;
type Actor = ReturnType<typeof createActor<Machine>>;
type Observe = (checkpoint: string, value: unknown) => void;

// Runs one history on the real machine, loaded here: a definition that
// cannot be created is an observed throw, like a message that throws.
async function onMachine(observe: Observe, run: (open: () => Actor) => void) {
  const random = vi.spyOn(Math, "random").mockReturnValue(0.25);
  const actors: Actor[] = [];
  try {
    const { gameMachine } = await import("../machine/gameMachine");
    run(() => {
      const actor = createActor(gameMachine, {
        clock: new SimulatedClock(),
      });
      actors.push(actor);
      actor.subscribe({ error: (error) => observe("error", String(error)) });
      actor.start();
      return actor;
    });
  } catch (error) {
    observe("error", String(error));
  } finally {
    for (const actor of actors) actor.stop();
    random.mockRestore();
  }
}

const create = (playerId: string, code = "TEST"): GameEvent => ({
  ...join(playerId),
  type: "CREATE_LOBBY",
  code,
});
// The game as data: absent and undefined read the same, as on a phone.
const game = (actor: Actor) => {
  const { value, context } = actor.getSnapshot();
  return JSON.parse(JSON.stringify({ value, context })) as {
    value: unknown;
    context: GameContext;
  };
};

// --- For every room, however it was used ------------------------------------

const USES = [
  "mode",
  "counts",
  "bot",
  "profile",
  "start",
  "pick",
  "ritual",
  "flog",
  "stash",
  "no",
  "deny",
  "lobby",
  "leave",
] as const;
type Use = (typeof USES)[number];
type Used = { crew: number; steps: { use: Use; by: number }[]; code: string };
const used: fc.Arbitrary<Used> = fc.record({
  // No crew at all is a room nobody has used.
  crew: fc.integer({ min: 0, max: 8 }),
  steps: fc.array(
    fc.record({
      use: fc.constantFrom<Use>(...USES),
      // Mostly the host, whose messages the lobby takes.
      by: fc.oneof(
        { arbitrary: fc.constant(0), weight: 3 },
        { arbitrary: fc.integer({ min: 0, max: 7 }), weight: 1 },
      ),
    }),
    { maxLength: 12 },
  ),
  code: fc.string({ minLength: 1, maxLength: 6 }),
});
const messageFor = (use: Use, by: number): GameEvent => {
  const playerId = id(by);
  const all: Record<Use, GameEvent> = {
    mode: { type: "SET_ROLE_DISTRIBUTION_MODE", playerId, mode: "manual" },
    counts: {
      type: "SET_ROLE_COUNTS",
      playerId,
      counts: { SAILOR: 1, PIRATE: 3, CULT_LEADER: 1, CULTIST: 1 },
    },
    bot: { type: "ADD_BOT", playerId },
    profile: {
      type: "UPDATE_PROFILE",
      playerId,
      name: "Mary",
      photoUrl: "x.png",
    },
    start: { type: "START_GAME", playerId },
    pick: { type: "SELECT_ROLE", playerId, role: "PIRATE" },
    ritual: { type: "START_CONVERSION", initiatorId: playerId },
    flog: { type: "FLOGGING_REQUEST", playerId, targetPlayerId: id(1) },
    stash: { type: "START_CULT_GUNS_STASH", initiatorId: playerId },
    no: { type: "RESPOND_CONVERSION", playerId, accept: false },
    deny: { type: "DENIAL_OF_COMMAND", playerId },
    lobby: { type: "BACK_TO_LOBBY", playerId },
    leave: { type: "LEAVE_LOBBY", playerId },
  };
  return all[use];
};
const by0 = (...uses: Use[]) => uses.map((use) => ({ use, by: 0 }));
const rooms: Record<string, Used> = {
  "never used": { crew: 0, steps: [], code: "NEW" },
  "manual roles": { crew: 6, steps: by0("mode"), code: "NEW" },
  "edited counts": { crew: 6, steps: by0("counts"), code: "NEW" },
  "a voyage": { crew: 6, steps: by0("start", "stash", "deny"), code: "NEW" },
  "the picks": { crew: 6, steps: by0("mode", "start", "pick"), code: "NEW" },
};

oracleProperty<Used, unknown>({
  id: "stage-fresh",
  owns: ["party/machine/gameMachine.ts#initialContext"],
  law: {
    statement:
      "For every room, however it was used before, the next lobby created there is the same as one in a new room: automatic mode, the table's role counts, and only its creator seated.",
    authority: `${APPROVED}this law, the leftover mode included; tuk-solita, 2026-12-20: "the next player to create a lobby there gets a fresh one and hosts it".`,
    limits:
      "The room is left by everyone, bots included, after up to eight players and twelve messages.",
  },
  histories: histories(used, rooms),
  // One lobby, whatever came before: only the creator and the code vary.
  model: ({ code }) => ({
    value: { lobby: "waiting" },
    context: {
      code,
      players: [
        {
          id: STRANGER,
          name: STRANGER,
          photoUrl: null,
          isHost: true,
          isOnline: true,
          isEliminated: false,
          isUnconvertible: false,
          notRole: null,
          hasTongue: true,
        },
      ],
      roleDistributionMode: "automatic",
      // One player's counts at this table: the Cult Leader every table has.
      roleCounts: { SAILOR: 0, PIRATE: 0, CULT_LEADER: 1, CULTIST: 0 },
      roleCountsCustomized: false,
      isFloggingUsed: false,
      isGunsStashUsed: false,
      isCultCabinSearchUsed: false,
      isOffWithTongueUsed: false,
      conversionCount: 0,
      feedTheKrakenCount: 0,
      cabinSearchCount: 0,
      convertedPlayerIds: [],
    },
  }),
  reached: ({ crew, steps }) => {
    if (crew === 0) return ["never used"];
    // The host's opening messages, which a lobby of six always takes.
    if (crew !== 6) return [];
    const opening = steps.filter((s) => s.by === 0).map((s) => s.use);
    if (opening[0] === "counts") return ["edited counts"];
    if (opening[0] === "start") return ["a voyage"];
    if (opening[0] !== "mode") return [];
    return opening[1] === "start"
      ? ["manual roles", "the picks"]
      : ["manual roles"];
  },
  driver: ({ crew, steps, code }, observe) =>
    onMachine(observe, (open) => {
      const actor = open();
      for (let i = 0; i < crew; i++)
        actor.send(i === 0 ? create(id(0), "OLD") : join(id(i)));
      for (const { use, by } of steps) actor.send(messageFor(use, by));
      for (const { id: playerId } of actor.getSnapshot().context.players)
        actor.send({ type: "LEAVE_LOBBY", playerId });
      actor.send(create(STRANGER, code));
      observe("lobby", game(actor));
    }),
  check: (_, trace, expected) =>
    check("stage-fresh", trace, "lobby", [expected]),
  calibrations: [
    ...calibration("stage-fresh", "manual roles", "lobby", "the old lobby"),
    ...actorFailure("stage-fresh", "a voyage"),
  ],
});
