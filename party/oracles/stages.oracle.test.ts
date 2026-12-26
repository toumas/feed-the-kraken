/**
 * This oracle owns the game's stages: which messages each of them takes, the
 * lobby a new host finds in a room that was used before, and what a phone's
 * message can save during the ritual's quiz. It is checked on the whole game
 * after a message, and owns the machine's definition and its first state in
 * party/machine/gameMachine.ts.
 *
 * ```ts
 * actor.send({ type: "FEED_THE_KRAKEN_REQUEST", playerId: "p1", targetPlayerId: "p2" }) // → nothing, except between actions
 * actor.send({ type: "RESET_GAME", playerId: "p0" }) // → nothing while roles are picked, or when p0 is not the host
 * actor.send({ type: "CREATE_LOBBY", playerId: "q0", code: "NEW" }) // → q0 alone, automatic roles, the table's counts, whatever the room was used for
 * actor.send({ type: "SUBMIT_CONVERSION_ACTION", playerId: "p1", action: "ANSWER_QUIZ", answer: "A" }) // → p1's answer is A; nothing without an answer
 * ```
 *
 * What does a host find who creates a lobby where another table chose manual
 * roles and left? The seats are gone, so nobody can see that the mode is
 * still manual, until Start asks everyone to pick a role.
 *
 * Three parts decide what a message does. The stage: the room is empty, in
 * the lobby, or in a voyage that is between actions, waiting on something,
 * or over. The sender: the host, the player who asked, the one who was asked,
 * the Cult Leader, or a stranger without a seat. The message itself.
 *
 * For every stage and every message, only the messages that stage accepts
 * change anything, and none throws. The oracles of the single actions say
 * this one action at a time; here it is one table, which a message added to
 * GameEvent must join before this file typechecks. For every room, however it
 * was used before, the next lobby created there is the same as one in a new
 * room: automatic mode, the table's role counts, and only its creator seated
 * (Decision by Tuomas Ukkola, GitHub tuk-solita, 2026-12-20: "the next player
 * to create a lobby there gets a fresh one"; GitHub toumas, 2026-12-24: the
 * mode included). For every message during the ritual's quiz, only ANSWER_QUIZ
 * with an answer saves an answer, and only PICK_PLAYER with a target changes
 * the choice. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24.
 *
 * The first model is the table: per stage, each accepted message and who may
 * send it. Every stage meets every sender, and each message goes to its own
 * copy of the stage, written so that it changes something wherever it is
 * accepted; the observation is the list of messages that changed the game.
 * The second model is one lobby, written out in full, that depends on nothing
 * but the creator and the code. Its histories send any message of a lobby or
 * a voyage in any order, then everyone leaves. The third keeps each player's
 * last answer and the Cult Leader's last eligible pick. The driver loads the
 * machine itself, so a definition that cannot be created shows as a throw.
 *
 * Limits: six seats, every sender in the game and online, nothing used up
 * before; what an accepted message does is each action's own oracle's. RESUME_QUIZ,
 * which only the server sends, moves no state a phone sees; its timer is the
 * timers oracle's. A host whose phone is gone without leaving stays the host. Bots
 * hold a room open like players, so an empty room is one they have left too.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { createActor, SimulatedClock } from "xstate";
import type { GameContext, GameEvent, Role } from "../machine/types";
import { actorFailure, calibration, check, histories, id, join } from "./parts";

const APPROVED = "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: ";
const SEATS = [0, 1, 2, 3, 4, 5].map(id);
const [HOST, ASKER, TARGET, LEADER] = SEATS;
const STRANGER = "q0";
const DEAL: Role[] = [
  "SAILOR",
  "PIRATE",
  "SAILOR",
  "CULT_LEADER",
  "PIRATE",
  "SAILOR",
];

// --- Driver parts -----------------------------------------------------------

type Machine = typeof import("../machine/gameMachine").gameMachine;
type Actor = ReturnType<typeof createActor<Machine>>;
type Observe = (checkpoint: string, value: unknown) => void;

// Runs one history on the real machine, loaded here: a definition that
// cannot be created is an observed throw, like a message that throws.
async function onMachine(
  observe: Observe,
  run: (open: (from?: Actor) => Actor) => void,
) {
  const random = vi.spyOn(Math, "random").mockReturnValue(0.25);
  const actors: Actor[] = [];
  try {
    const { gameMachine } = await import("../machine/gameMachine");
    run((from) => {
      const actor = createActor(gameMachine, {
        clock: new SimulatedClock(),
        ...(from && { snapshot: from.getPersistedSnapshot() as never }),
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

const lobby: GameEvent[] = [create(HOST), ...SEATS.slice(1).map(join)];
const picking: GameEvent[] = [
  ...lobby,
  { type: "SET_ROLE_DISTRIBUTION_MODE", playerId: HOST, mode: "manual" },
  { type: "START_GAME", playerId: HOST },
];
const idle: GameEvent[] = [
  ...picking,
  ...SEATS.flatMap((playerId, i): GameEvent[] => [
    { type: "SELECT_ROLE", playerId, role: DEAL[i] },
    { type: "CONFIRM_ROLE", playerId },
  ]),
];
const ritual: GameEvent[] = [
  ...idle,
  { type: "START_CONVERSION", initiatorId: ASKER },
];
const quiz: GameEvent[] = [
  ...ritual,
  ...SEATS.map(
    (playerId): GameEvent => ({
      type: "RESPOND_CONVERSION",
      playerId,
      accept: true,
    }),
  ),
];
const search: GameEvent[] = [
  ...idle,
  { type: "START_CULT_CABIN_SEARCH", initiatorId: ASKER },
];
const stash: GameEvent[] = [
  ...idle,
  { type: "START_CULT_GUNS_STASH", initiatorId: ASKER },
];
const asked = { playerId: ASKER, targetPlayerId: TARGET };

// --- For every stage and every message --------------------------------------

type Type = GameEvent["type"];
type Who = "anyone" | "stranger" | "seat" | "host" | keyof typeof ONE | "ready";
const ONE = { target: TARGET, leader: LEADER } as const;
const SENDERS = [HOST, ASKER, TARGET, LEADER, STRANGER];

// Whether this sender is one the table names. The asker and the host both
// call a request off; the player who opened a stash is ready already.
const is = (who: Who | "asker or host", sender: string) => {
  const seated = sender !== STRANGER;
  switch (who) {
    case "anyone":
      return true;
    case "stranger":
      return !seated;
    case "seat":
      return seated;
    case "host":
      return sender === HOST;
    case "asker or host":
      return sender === HOST || sender === ASKER;
    case "ready":
      return seated && sender !== ASKER;
    default:
      return sender === ONE[who];
  }
};

type Row = Partial<Record<Type, Who | "asker or host">>;
// Any stage of a voyage: a player drops or leaves.
const aboard: Row = { PLAYER_DISCONNECTED: "seat", LEAVE_LOBBY: "seat" };
// Once the roles are dealt, the host may also deal the voyage again.
const dealt: Row = { ...aboard, RESET_GAME: "host" };
const request = (response: Type): Row => ({
  ...dealt,
  [response]: "target",
  CANCEL_REMOVAL_REQUEST: "asker or host",
});
const STAGES = {
  empty: {
    path: [create(HOST), { type: "LEAVE_LOBBY", playerId: HOST }],
    accepts: { CREATE_LOBBY: "anyone" },
  },
  lobby: {
    // The host edited the counts, so there is an edit to reset.
    path: [
      ...lobby,
      {
        type: "SET_ROLE_COUNTS",
        playerId: HOST,
        counts: { SAILOR: 2, PIRATE: 2, CULT_LEADER: 1, CULTIST: 1 },
      },
    ],
    accepts: {
      ...aboard,
      JOIN_LOBBY: "stranger",
      UPDATE_PROFILE: "seat",
      KICK_PLAYER: "host",
      ADD_BOT: "host",
      SET_ROLE_DISTRIBUTION_MODE: "host",
      SET_ROLE_COUNTS: "host",
      RESET_ROLE_COUNTS: "host",
      START_GAME: "host",
    },
  },
  picking: {
    path: picking,
    accepts: {
      ...aboard,
      SELECT_ROLE: "seat",
      CANCEL_ROLE_SELECTION: "seat",
    },
  },
  // Only a pick can be confirmed. Decision by Tuomas Ukkola (GitHub toumas),
  // 2026-12-26: "a confirmation without a pick changes nothing".
  picked: {
    path: [
      ...picking,
      ...SEATS.map(
        (playerId): GameEvent => ({
          type: "SELECT_ROLE",
          playerId,
          role: "SAILOR",
        }),
      ),
    ],
    accepts: {
      ...aboard,
      SELECT_ROLE: "seat",
      CONFIRM_ROLE: "seat",
      CANCEL_ROLE_SELECTION: "seat",
    },
  },
  idle: {
    // One player is out, so there is something for Reset to undo.
    path: [...idle, { type: "DENIAL_OF_COMMAND", playerId: SEATS[5] }],
    accepts: {
      ...dealt,
      BACK_TO_LOBBY: "host",
      DENIAL_OF_COMMAND: "seat",
      START_CONVERSION: "seat",
      START_CULT_CABIN_SEARCH: "seat",
      START_CULT_GUNS_STASH: "seat",
      CABIN_SEARCH_REQUEST: "seat",
      FLOGGING_REQUEST: "seat",
      FEED_THE_KRAKEN_REQUEST: "seat",
      OFF_WITH_TONGUE_REQUEST: "seat",
    },
  },
  ritual: { path: ritual, accepts: { ...dealt, RESPOND_CONVERSION: "seat" } },
  "ritual quiz": {
    path: quiz,
    accepts: { ...dealt, SUBMIT_CONVERSION_ACTION: "seat" },
  },
  "Captain's search": {
    path: [...idle, { type: "CABIN_SEARCH_REQUEST", ...asked }],
    accepts: request("CABIN_SEARCH_RESPONSE"),
  },
  flogging: {
    path: [...idle, { type: "FLOGGING_REQUEST", ...asked }],
    accepts: request("FLOGGING_CONFIRMATION_RESPONSE"),
  },
  "Feed the Kraken": {
    path: [...idle, { type: "FEED_THE_KRAKEN_REQUEST", ...asked }],
    accepts: request("FEED_THE_KRAKEN_RESPONSE"),
  },
  "Off with the Tongue": {
    path: [...idle, { type: "OFF_WITH_TONGUE_REQUEST", ...asked }],
    accepts: request("OFF_WITH_TONGUE_RESPONSE"),
  },
  "Cult search": {
    path: search,
    accepts: {
      ...dealt,
      CLAIM_CULT_CABIN_SEARCH_ROLE: "seat",
      CANCEL_CULT_CABIN_SEARCH: "seat",
    },
  },
  "Cult search quiz": {
    path: [
      ...search,
      ...SEATS.map(
        (playerId, i): GameEvent => ({
          type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
          playerId,
          role: (["CAPTAIN", "NAVIGATOR", "LIEUTENANT"] as const)[i] ?? "CREW",
        }),
      ),
    ],
    accepts: { ...dealt, SUBMIT_CULT_CABIN_SEARCH_ACTION: "seat" },
  },
  stash: {
    path: stash,
    accepts: {
      ...dealt,
      CONFIRM_CULT_GUNS_STASH_READY: "ready",
      CANCEL_CULT_GUNS_STASH: "seat",
    },
  },
  "stash quiz": {
    path: [
      ...stash,
      ...SEATS.map(
        (playerId): GameEvent => ({
          type: "CONFIRM_CULT_GUNS_STASH_READY",
          playerId,
        }),
      ),
    ],
    accepts: {
      ...dealt,
      SUBMIT_CULT_GUNS_STASH_ACTION: "seat",
      SUBMIT_CULT_GUNS_STASH_DISTRIBUTION: "leader",
    },
  },
  over: {
    path: [
      ...idle,
      {
        type: "FEED_THE_KRAKEN_REQUEST",
        playerId: ASKER,
        targetPlayerId: LEADER,
      },
      {
        type: "FEED_THE_KRAKEN_RESPONSE",
        playerId: LEADER,
        captainId: ASKER,
        confirmed: true,
      },
    ],
    accepts: { ...dealt, BACK_TO_LOBBY: "host" },
  },
} satisfies Record<string, { path: GameEvent[]; accepts: Row }>;
type Stage = keyof typeof STAGES;

// One of every message, from this sender, that changes something wherever
// it is accepted. The type makes a new message join this list.
const messages = (playerId: string) => {
  const at = { playerId, targetPlayerId: SEATS[4] };
  const starts = { initiatorId: playerId };
  const yes = { playerId, confirmed: true, captainId: ASKER };
  return {
    CREATE_LOBBY: { ...join(playerId), code: "NEW" },
    JOIN_LOBBY: join(playerId),
    UPDATE_PROFILE: { playerId, name: "Mary", photoUrl: null },
    LEAVE_LOBBY: { playerId },
    KICK_PLAYER: at,
    ADD_BOT: { playerId },
    SET_ROLE_DISTRIBUTION_MODE: { playerId, mode: "manual" },
    SET_ROLE_COUNTS: {
      playerId,
      counts: { SAILOR: 1, PIRATE: 3, CULT_LEADER: 1, CULTIST: 1 },
    },
    RESET_ROLE_COUNTS: { playerId },
    START_GAME: { playerId },
    SELECT_ROLE: { playerId, role: "PIRATE" },
    CONFIRM_ROLE: { playerId },
    CANCEL_ROLE_SELECTION: { playerId },
    DENIAL_OF_COMMAND: { playerId },
    CABIN_SEARCH_REQUEST: at,
    CABIN_SEARCH_RESPONSE: { ...yes, searcherId: ASKER },
    FLOGGING_REQUEST: at,
    FLOGGING_CONFIRMATION_RESPONSE: { ...yes, hostId: ASKER },
    START_CONVERSION: starts,
    RESPOND_CONVERSION: { playerId, accept: false },
    SUBMIT_CONVERSION_ACTION: { playerId, action: "ANSWER_QUIZ", answer: "A" },
    START_CULT_CABIN_SEARCH: starts,
    CLAIM_CULT_CABIN_SEARCH_ROLE: { playerId, role: "CREW" },
    CANCEL_CULT_CABIN_SEARCH: { playerId },
    SUBMIT_CULT_CABIN_SEARCH_ACTION: { playerId, answer: "A" },
    START_CULT_GUNS_STASH: starts,
    CONFIRM_CULT_GUNS_STASH_READY: { playerId },
    SUBMIT_CULT_GUNS_STASH_DISTRIBUTION: {
      playerId,
      distribution: { [HOST]: 3 },
    },
    SUBMIT_CULT_GUNS_STASH_ACTION: { playerId, answer: "A" },
    CANCEL_CULT_GUNS_STASH: { playerId },
    CANCEL_REMOVAL_REQUEST: { playerId },
    FEED_THE_KRAKEN_REQUEST: at,
    FEED_THE_KRAKEN_RESPONSE: yes,
    OFF_WITH_TONGUE_REQUEST: at,
    OFF_WITH_TONGUE_RESPONSE: yes,
    RESET_GAME: { playerId },
    BACK_TO_LOBBY: { playerId },
    PLAYER_DISCONNECTED: { playerId },
    RESUME_QUIZ: {},
  } satisfies { [T in Type]: Omit<Extract<GameEvent, { type: T }>, "type"> };
};

type Visit = { stage: Stage; sender: string };
const visits: Visit[] = (Object.keys(STAGES) as Stage[]).flatMap((stage) =>
  SENDERS.map((sender) => ({ stage, sender })),
);

oracleProperty<Visit, string[]>({
  id: "stage-messages",
  owns: [
    "party/machine/gameMachine.ts#gameMachine",
    "party/machine/gameMachine.ts#initialContext",
  ],
  law: {
    statement:
      "For every stage and every message, only the messages that stage accepts change anything, and none throws.",
    authority: `${APPROVED}this law. Each row is a law of the action's own oracle: "any other start changes nothing" (ritual), "anyone else's Back to Lobby changes nothing" (endgame).`,
    limits:
      "Six seats, every sender in the game and online, nothing used up before. What an accepted message does is each action's own oracle's.",
  },
  histories: visits,
  label: ({ stage, sender }) => `${stage}, from ${sender}`,
  model: ({ stage, sender }) =>
    Object.entries(STAGES[stage].accepts)
      .filter(([, who]) => is(who as Who, sender))
      .map(([type]) => type)
      .sort(),
  driver: ({ stage, sender }, observe) =>
    onMachine(observe, (open) => {
      const actor = open();
      for (const event of STAGES[stage].path) actor.send(event);
      const changed: string[] = [];
      for (const [type, rest] of Object.entries(messages(sender))) {
        const copy = open(actor);
        const before = JSON.stringify(game(copy));
        copy.send({ ...rest, type } as GameEvent);
        if (JSON.stringify(game(copy)) !== before) changed.push(type);
      }
      observe("changed", changed.sort());
    }),
  check: (_, trace, expected) =>
    check("stage-messages", trace, "changed", [expected]),
  calibrations: [
    {
      name: "a stage that takes a stranger's kick",
      law: "stage-messages",
      history: { enumerated: 4 },
      corrupt: (trace) =>
        trace.map((x) => ({ ...x, value: ["CREATE_LOBBY", "KICK_PLAYER"] })),
    },
    {
      name: "a message that throws",
      law: "stage-messages",
      history: { enumerated: 0 },
      corrupt: (trace) => [...trace, { checkpoint: "error", value: "failure" }],
    },
  ],
});

// --- For every room, however it was used ------------------------------------

const USES = [
  "mode",
  "counts",
  "bot",
  "kick",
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
    { maxLength: 12, size: "max" },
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
    kick: { type: "KICK_PLAYER", playerId, targetPlayerId: id(1) },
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
  "a kick": { crew: 6, steps: by0("kick"), code: "NEW" },
  "a voyage": { crew: 6, steps: by0("start", "stash", "deny"), code: "NEW" },
  "the picks": { crew: 6, steps: by0("mode", "start", "pick"), code: "NEW" },
};

oracleProperty<Used, unknown>({
  id: "stage-fresh",
  owns: [
    "party/machine/gameMachine.ts#gameMachine",
    "party/machine/gameMachine.ts#initialContext",
  ],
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
      kickedPlayerIds: [],
      results: [],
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
    if (opening[0] === "kick") return ["a kick"];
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

// --- For every message during the ritual's quiz -----------------------------

type Act = {
  by: number;
  action: "ANSWER_QUIZ" | "PICK_PLAYER" | "SOMETHING_ELSE" | null;
  target: number | null;
  answer: string | null;
};
const act: fc.Arbitrary<Act> = fc.record({
  // The Cult Leader sends as often as everyone else together.
  by: fc.oneof(fc.constant(3), fc.integer({ min: 0, max: 5 })),
  action: fc.constantFrom("ANSWER_QUIZ", "PICK_PLAYER", "SOMETHING_ELSE", null),
  target: fc.option(fc.integer({ min: 0, max: 5 })),
  answer: fc.option(fc.constantFrom("A", "B", "C", "")),
});
const L = 3;
const say = (
  action: Act["action"],
  target: number | null,
  answer: string | null,
  by = L,
): Act => ({ by, action, target, answer });
const acts: Record<string, Act[]> = {
  "answer kept": [
    say("ANSWER_QUIZ", null, "A", 1),
    say("ANSWER_QUIZ", null, "", 1),
    say("ANSWER_QUIZ", null, null, 1),
  ],
  "pick kept": [say("PICK_PLAYER", 1, null), say("PICK_PLAYER", null, "A")],
  "another action": [say("SOMETHING_ELSE", 1, "A"), say(null, 1, "A")],
  // Each action reads its own field and leaves the other one alone.
  "both fields": [say("ANSWER_QUIZ", 1, "A"), say("PICK_PLAYER", 2, "B")],
};
type Saved = { answers: Record<string, string>; choice: string | null };

oracleProperty<Act[], Saved[]>({
  id: "stage-quiz-action",
  owns: [
    "party/machine/gameMachine.ts#gameMachine",
    "party/machine/gameMachine.ts#submitConversionAction",
  ],
  law: {
    statement:
      "For every message during the ritual's quiz, only ANSWER_QUIZ with an answer saves an answer, and only PICK_PLAYER with a target changes the choice.",
    authority: `${APPROVED}this law.`,
    limits:
      "Only players in the game send, and every seat but the Cult Leader's own may be picked; who else may not be is the conversion oracle's.",
  },
  histories: histories(fc.array(act, { maxLength: 12, size: "max" }), acts),
  model: (history) => {
    let saved: Saved = { answers: {}, choice: null };
    return history.map(({ by, action, target, answer }) => {
      if (action === "ANSWER_QUIZ" && answer)
        saved = { ...saved, answers: { ...saved.answers, [id(by)]: answer } };
      if (action === "PICK_PLAYER" && by === L && target !== null)
        saved = { ...saved, choice: target === L ? saved.choice : id(target) };
      return saved;
    });
  },
  reached: (history) => {
    const out = new Set<string>();
    const answered = new Set<number>();
    let picked = false;
    for (const { by, action, target, answer } of history) {
      if (action === "ANSWER_QUIZ") {
        if (answer) answered.add(by);
        else if (answered.has(by)) out.add("answer kept");
      } else if (action === "PICK_PLAYER") {
        if (by === L && target === null && picked) out.add("pick kept");
        picked ||= by === L && target !== null && target !== L;
      } else if (by === L && target !== null && answer)
        out.add("another action");
      if (action && action !== "SOMETHING_ELSE" && target !== null && answer)
        out.add("both fields");
    }
    return [...out];
  },
  driver: (history, observe) =>
    onMachine(observe, (open) => {
      const actor = open();
      for (const event of quiz) actor.send(event);
      for (const { by, action, target, answer } of history) {
        // A phone's message is untyped: any field may be missing or unknown.
        actor.send({
          type: "SUBMIT_CONVERSION_ACTION",
          playerId: id(by),
          ...(action !== null && { action }),
          ...(target !== null && { targetId: id(target) }),
          ...(answer !== null && { answer }),
        } as GameEvent);
        const round = game(actor).context.conversionStatus?.round;
        observe("saved", {
          answers: round?.playerAnswers,
          choice: round?.leaderChoice,
        });
      }
    }),
  check: (_, trace, expected) =>
    check("stage-quiz-action", trace, "saved", expected),
  calibrations: [
    ...calibration("stage-quiz-action", "another action", "saved", {
      answers: { [LEADER]: "A" },
      choice: null,
    }),
    ...actorFailure("stage-quiz-action", "both fields"),
  ],
});
