/**
 * This oracle owns who a message speaks for. party/identity.ts decides what
 * the game receives for each client message. The game machine accepts a
 * prompt's answer only from the prompted player, tells the asker only of the
 * target's refusal, and takes resets and bots only from the host. It owns
 * identity.ts, prompts.ts and the isHost and isPromptedPlayer guards.
 *
 * ```ts
 * admit(identity, "c1", {type:"SUBMIT_CONVERSION_ACTION",playerId:"p0",...}) // → playerId of c1's seat
 * admit(identity, "c2", {type:"JOIN_LOBBY",playerId:"p0",secret:"wrong"}) // → errors.seatTaken when p0 holds another secret
 * actor.send({type:"FLOGGING_CONFIRMATION_RESPONSE",playerId:"p3",confirmed:true}) // → still pending when p2 was asked
 * denialNotice(context, {type:"FLOGGING_CONFIRMATION_RESPONSE",playerId:"p2",confirmed:false}) // → errors.floggingDenied to the asker
 * actor.send({type:"RESET_GAME",playerId:"p1"}) // → ignored unless p1 hosts
 * ```
 *
 * Why is a player ID not enough? Every client receives every ID in the
 * roster, so an ID says who a message is about, never who sent it.
 * The seat is what a connection earned by joining with the secret that first
 * claimed that ID; the secrets outlive a server restart, the seats do not.
 * For every message from a seated connection, the game receives it with the
 * seat in playerId, and in initiatorId when the event has one. A connection
 * without a seat, a malformed message, or a server-only event reaches
 * nothing: PLAYER_DISCONNECTED, RESUME_QUIZ, and the events XState raises
 * for itself, which stop the game for good (xstate.stop, or the wildcard *
 * and xstate.error, which it throws on) or end a quiz before its countdown
 * (xstate.after). For every join, a seat takes the
 * secret it first registered, says errors.seatTaken for another and
 * errors.seatSecretRequired for none, and the game never receives a secret.
 * For every join as a bot's ID (bot-1, whether or not that bot sits yet), no
 * secret opens the seat: errors.seatTaken. A phone that got in would read the
 * bot's role and play for it. Decision by Tuomas Ukkola (GitHub toumas),
 * 2026-12-24: no phone holds a bot's seat.
 * For every closed connection, its seat goes offline only when no other tab
 * holds it (party/index.ts, onClose).
 * For every prompt, only the prompted player's answer resolves it, and only
 * their refusal sends the asker the prompt's denial notice.
 * For every RESET_GAME or ADD_BOT, only the host's changes the game.
 * Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-16: the server binds
 * the sender to the connection, a per-seat secret guards rejoining, prompts
 * take answers only from their target, and reset and bots are host-only.
 *
 * The transport model keeps its own map of connections and secrets over
 * three connections, three seats and two bot IDs, so tabs share seats and
 * joins collide;
 * a restart keeps the secrets and drops the seats, as GameServer.onStart does.
 * The game model predicts the pending prompt, the notice and the host's
 * effect from the plan alone. GameServer imports cloudflare:workers, so its
 * storage writes and socket sends are not driven here.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { admit, createIdentity, release } from "../identity";
import { denialNotice } from "../machine/prompts";
import { calibration, check, histories, id, voyage } from "./voyage";

const decision = "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-16: ";

// --- Transport ------------------------------------------------------------

// Client messages with their sender field (app/types.ts, ClientMessage).
const actions = [
  ["SUBMIT_CONVERSION_ACTION", "playerId"],
  ["START_CONVERSION", "initiatorId"],
  ["FLOGGING_CONFIRMATION_RESPONSE", null],
  ["RESET_GAME", null],
  ["KICK_PLAYER", "playerId"],
  ["START_CULT_GUNS_STASH", "initiatorId"],
] as const;
// What the server and XState send themselves.
const serverOnly = [
  "PLAYER_DISCONNECTED",
  "RESUME_QUIZ",
  "xstate.stop",
  "xstate.after.conversionQuiz.game.playing.conversion.active",
  "xstate.error.actor.quiz",
  "*",
] as const;
// Malformed messages: the first four reach nothing, the last two are joins
// whose seat or secret is not a string.
const junk: unknown[] = [
  null,
  "text",
  { type: 7 },
  42,
  { type: "JOIN_LOBBY", playerId: 5, secret: "secret0" },
  { type: "JOIN_LOBBY", playerId: "p0", secret: 9 },
];
const SECRETLESS = "errors.seatSecretRequired";
const TAKEN = "errors.seatTaken";

type Step =
  | {
      conn: number;
      kind: "join";
      create: boolean;
      seat: number;
      secret: number | null;
    }
  | { conn: number; kind: "act"; action: number; claimed: number }
  | { conn: number; kind: "server"; action: number; claimed: number }
  | { conn: number; kind: "junk"; variant: number }
  | { conn: number; kind: "close" }
  | { conn: number; kind: "restart" };
type Wire = Step[];

const seat = fc.integer({ min: 0, max: 2 });
// Seats 3 and 4 are bot IDs, which a phone may name but never hold.
const claimable = fc.integer({ min: 0, max: 4 });
const claimed = (s: number) => ["p0", "p1", "p2", "bot-1", "bot-12"][s];
const conn = fc.integer({ min: 0, max: 2 });
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    conn,
    kind: fc.constant("join" as const),
    create: fc.boolean(),
    seat: claimable,
    secret: fc.option(seat, { nil: null }),
  }),
  fc.record({
    conn,
    kind: fc.constant("act" as const),
    action: fc.integer({ min: 0, max: actions.length - 1 }),
    claimed: seat,
  }),
  fc.record({
    conn,
    kind: fc.constant("server" as const),
    action: fc.integer({ min: 0, max: serverOnly.length - 1 }),
    claimed: seat,
  }),
  fc.record({
    conn,
    kind: fc.constant("junk" as const),
    variant: fc.integer({ min: 0, max: junk.length - 1 }),
  }),
  fc.record({ conn, kind: fc.constant("close" as const) }),
  fc.record({ conn, kind: fc.constant("restart" as const) }),
);
const joinAs = (c: number, s: number, secret: number | null = s): Step => ({
  conn: c,
  kind: "join",
  create: false,
  seat: s,
  secret,
});
const act = (c: number, claimed: number, action = 0): Step => ({
  conn: c,
  kind: "act",
  action,
  claimed,
});
const close = (c: number): Step => ({ conn: c, kind: "close" });
const wires: Record<string, Wire> = {
  spoof: [joinAs(0, 0), joinAs(1, 1), act(1, 0)],
  initiator: [joinAs(0, 0), joinAs(1, 1), act(1, 0, 1)],
  responder: [joinAs(0, 0), joinAs(1, 1), act(1, 0, 2)],
  unseated: [act(2, 0), act(2, 1, 3), close(2)],
  server: [
    joinAs(0, 0),
    ...serverOnly.map(
      (_, action): Step => ({ conn: 0, kind: "server", action, claimed: 1 }),
    ),
  ],
  junk: [
    joinAs(0, 0),
    ...junk.map((_, v): Step => ({ conn: 0, kind: "junk", variant: v })),
  ],
  stolen: [joinAs(0, 0), joinAs(1, 0, 1), act(1, 0)],
  secretless: [joinAs(0, 0, null), act(0, 0)],
  tabs: [joinAs(0, 0), joinAs(1, 0), close(0), close(1)],
  rejoin: [joinAs(0, 0), close(0), joinAs(1, 0), act(1, 2)],
  // The bot's seat stays shut, and the phone keeps the seat it had.
  bot: [
    joinAs(0, 3, 0),
    joinAs(0, 0),
    joinAs(0, 4, 0),
    joinAs(1, 3, 1),
    act(0, 1),
    act(1, 1),
  ],
  restart: [
    joinAs(0, 0),
    { conn: 0, kind: "restart" },
    act(0, 1),
    joinAs(1, 0, 1),
    joinAs(1, 0),
  ],
};

const message = (s: Step): unknown => {
  if (s.kind === "close" || s.kind === "restart") return undefined;
  if (s.kind === "junk") return junk[s.variant];
  if (s.kind === "server")
    return { type: serverOnly[s.action], playerId: id(s.claimed) };
  if (s.kind === "act") {
    const [type, field] = actions[s.action];
    return field ? { type, [field]: id(s.claimed) } : { type };
  }
  return {
    type: s.create ? "CREATE_LOBBY" : "JOIN_LOBBY",
    playerId: claimed(s.seat),
    playerName: "n",
    playerPhoto: null,
    ...(s.secret === null ? {} : { secret: `secret${s.secret}` }),
  };
};

// The model: a map of seats per connection and the first secret per seat.
// Each step owes one observation at its checkpoint; a restart owes none.
function transport(wire: Wire) {
  const seats = new Map<number, string>();
  const secrets = new Map<string, string>();
  const out: Array<{ checkpoint: string; value: unknown }> = [];
  for (const s of wire) {
    if (s.kind === "restart") {
      seats.clear();
      continue;
    }
    if (s.kind === "close") {
      const held = seats.get(s.conn);
      seats.delete(s.conn);
      const offline = held && ![...seats.values()].includes(held);
      out.push({ checkpoint: "release", value: offline ? held : null });
      continue;
    }
    if (s.kind === "junk") {
      out.push(
        s.variant < 4
          ? { checkpoint: "act", value: "drop" }
          : { checkpoint: "join", value: SECRETLESS },
      );
      continue;
    }
    if (s.kind === "server") {
      out.push({ checkpoint: "act", value: "drop" });
      continue;
    }
    if (s.kind === "act") {
      const sender = seats.get(s.conn);
      const field = actions[s.action][1];
      out.push({
        checkpoint: "act",
        value: sender
          ? {
              ...(message(s) as object),
              playerId: sender,
              ...(field === "initiatorId" ? { initiatorId: sender } : {}),
            }
          : "drop",
      });
      continue;
    }
    const claim = claimed(s.seat);
    const { secret, ...event } = message(s) as Record<string, unknown>;
    const known = secrets.get(claim);
    if (secret === undefined) {
      out.push({ checkpoint: "join", value: SECRETLESS });
    } else if (s.seat > 2 || (known !== undefined && known !== secret)) {
      out.push({ checkpoint: "join", value: TAKEN });
    } else {
      secrets.set(claim, secret as string);
      seats.set(s.conn, claim);
      out.push({ checkpoint: "join", value: event });
    }
  }
  return out;
}

function reachedOnWire(wire: Wire) {
  const reached = new Set<string>();
  const trace = transport(wire).values();
  const registered = new Set<number>();
  let restarted = false;
  for (const s of wire) {
    if (s.kind === "restart") {
      restarted = true;
      continue;
    }
    const out = trace.next().value?.value as
      | Record<string, unknown>
      | string
      | null;
    if (s.kind === "junk") reached.add("junk");
    if (s.kind === "server") reached.add("server");
    if (s.kind === "act" && out === "drop") reached.add("unseated");
    if (
      s.kind === "act" &&
      typeof out === "object" &&
      out?.playerId !== id(s.claimed)
    ) {
      const field = actions[s.action][1];
      reached.add(
        field === "initiatorId" ? "initiator" : field ? "spoof" : "responder",
      );
    }
    if (s.kind === "join") {
      if (s.secret === null) reached.add("secretless");
      else if (s.seat > 2) reached.add("bot");
      else if (out === TAKEN) reached.add(restarted ? "restart" : "stolen");
      else if (typeof out === "object") {
        if (registered.has(s.seat)) reached.add("rejoin");
        registered.add(s.seat);
      }
    }
    if (s.kind === "close" && out === null) reached.add("tabs");
  }
  return reached;
}

for (const [checkpoint, statement, authority, wrong, constructed] of [
  [
    "act",
    "For every message, the game receives the sending seat as playerId and initiatorId, and nothing from an unseated connection, for a malformed message or for a server-only event.",
    `${decision}the sender is the connection's seat.`,
    "drop",
    "spoof",
  ],
  [
    "join",
    "For every join, a player's seat accepts only the secret it first registered, across restarts, a bot's seat accepts none, and the game never receives the secret.",
    `${decision}a per-seat secret guards rejoining. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: no phone holds a bot's seat.`,
    "errors.seatTaken",
    "rejoin",
  ],
  [
    "release",
    "For every closed connection, its seat goes offline only when no other connection holds it.",
    "party/index.ts, onClose: only the final connection leaving makes the player offline.",
    null,
    "tabs",
  ],
] as const) {
  const law = `identity-${checkpoint}`;
  oracleProperty<Wire, unknown[]>({
    id: law,
    owns: ["party/identity.ts"],
    law: {
      statement,
      authority,
      limits:
        "Three connections, three seats and two bot IDs. GameServer's storage writes and socket sends are not driven.",
    },
    histories: histories(fc.array(step, { maxLength: 14, size: "max" }), wires),
    reached: reachedOnWire,
    model: (wire) =>
      transport(wire)
        .filter((o) => o.checkpoint === checkpoint)
        .map((o) => o.value),
    driver(wire, observe) {
      try {
        let identity = createIdentity();
        for (const s of wire) {
          const c = `c${s.conn}`;
          if (s.kind === "restart") {
            identity = createIdentity(Object.fromEntries(identity.secrets));
          } else if (s.kind === "close") {
            observe("release", release(identity, c) ?? null);
          } else {
            const admission = admit(identity, c, message(s));
            const isJoin =
              s.kind === "join" || (s.kind === "junk" && s.variant >= 4);
            observe(
              isJoin ? "join" : "act",
              admission.kind === "forward"
                ? (admission.event as unknown)
                : admission.kind === "reject"
                  ? admission.error
                  : admission.kind,
            );
          }
        }
      } catch (error) {
        observe("error", String(error));
      }
    },
    check: (_, trace, expected) => check(law, trace, checkpoint, expected),
    calibrations: calibration(law, constructed, checkpoint, wrong),
  });
}

// --- Game: prompts and host -------------------------------------------------

const prompts = [
  [
    "CABIN_SEARCH_REQUEST",
    "CABIN_SEARCH_RESPONSE",
    "cabinSearchAction",
    "errors.cabinSearchDenied",
  ],
  [
    "FLOGGING_REQUEST",
    "FLOGGING_CONFIRMATION_RESPONSE",
    "floggingAction",
    "errors.floggingDenied",
  ],
  [
    "FEED_THE_KRAKEN_REQUEST",
    "FEED_THE_KRAKEN_RESPONSE",
    "feedTheKraken",
    "errors.feedTheKrakenDenied",
  ],
  [
    "OFF_WITH_TONGUE_REQUEST",
    "OFF_WITH_TONGUE_RESPONSE",
    "offWithTongueAction",
    "errors.offWithTongueDenied",
  ],
] as const;
// Seat 0 hosts and asks; the target and the answering seats vary. A stray
// answer of some kind may arrive while no prompt is open.
type Play = {
  prompt: number;
  target: number;
  stray: [number, number, boolean] | null;
  answers: Array<[number, boolean]>;
  host: "reset" | "bot";
  senders: number[];
};
const seat5 = fc.integer({ min: 0, max: 4 });
const play: fc.Arbitrary<Play> = fc.record({
  prompt: fc.integer({ min: 0, max: prompts.length - 1 }),
  target: fc.integer({ min: 1, max: 4 }),
  stray: fc.option(
    fc.tuple(
      fc.integer({ min: 0, max: prompts.length - 1 }),
      seat5,
      fc.boolean(),
    ),
    { nil: null },
  ),
  answers: fc.array(fc.tuple(seat5, fc.boolean()), { maxLength: 5 }),
  host: fc.constantFrom("reset" as const, "bot" as const),
  senders: fc.array(seat5, { maxLength: 4 }),
});
const plays: Record<string, Play> = {
  bystander: {
    prompt: 1,
    target: 2,
    stray: null,
    answers: [
      [3, false],
      [2, false],
    ],
    host: "reset",
    senders: [1, 0],
  },
  asker: {
    prompt: 2,
    target: 3,
    stray: null,
    answers: [
      [0, true],
      [3, true],
    ],
    host: "bot",
    senders: [2, 0],
  },
  target: {
    prompt: 0,
    target: 1,
    stray: null,
    answers: [[1, false]],
    host: "reset",
    senders: [0],
  },
  stray: {
    prompt: 3,
    target: 2,
    stray: [0, 2, false],
    answers: [],
    host: "reset",
    senders: [],
  },
  guest: {
    prompt: 3,
    target: 4,
    stray: null,
    answers: [[4, false]],
    host: "bot",
    senders: [3, 4],
  },
  mutiny: {
    prompt: 0,
    target: 1,
    stray: null,
    answers: [],
    host: "reset",
    senders: [2, 0, 3],
  },
};

// Before the request nothing is open: a stray answer changes nothing and
// tells no one. Until the target answers, the prompt stays open and nobody is
// told. The target's answer closes it, and a refusal tells the asker. Where
// the game goes once the prompt closes is each action's own law.
function answered(p: Play) {
  const out: unknown[] = p.stray ? [["closed", null]] : [];
  const [, , state, denied] = prompts[p.prompt];
  for (const [who, confirmed] of p.answers) {
    const closes = who === p.target;
    const notice = closes && !confirmed ? { to: id(0), message: denied } : null;
    out.push([closes ? "closed" : state, notice]);
    if (closes) break;
  }
  return out;
}
// Only seat 0 hosts: its reset revives the eliminated seat, its bot joins.
function hosted(p: Play) {
  let done = false;
  let bots = 0;
  return p.senders.map((s) => {
    if (s === 0) {
      done = true;
      bots++;
    }
    return p.host === "reset" ? !done : 5 + bots;
  });
}

for (const [checkpoint, statement, authority, wrong, constructed] of [
  [
    "prompt",
    "For every prompt, only the prompted player's answer resolves it, and only their refusal sends the asker the denial notice.",
    `${decision}prompts take answers only from their target.`,
    ["idle", null],
    "bystander",
  ],
  [
    "host",
    "For every RESET_GAME or ADD_BOT, only the host's changes the game.",
    `${decision}reset and bots are host-only.`,
    99,
    "guest",
  ],
] as const) {
  const law = `identity-${checkpoint}`;
  oracleProperty<Play, unknown[]>({
    id: law,
    owns: [
      "party/machine/prompts.ts",
      "party/machine/gameMachine.ts#isHost",
      "party/machine/gameMachine.ts#isPromptedPlayer",
    ],
    law: {
      statement,
      authority,
      limits:
        "Five seats with seat 0 hosting and asking. Prompt outcomes after the target answers belong to each action's own tests.",
    },
    histories: histories(play, plays),
    reached: (p) => {
      const reached = new Set<string>();
      const first = p.answers.findIndex(([w]) => w === p.target);
      const before = first < 0 ? p.answers : p.answers.slice(0, first);
      if (before.some(([w]) => w === 0)) reached.add("asker");
      if (before.some(([w]) => w !== 0)) reached.add("bystander");
      if (first >= 0) reached.add("target");
      if (p.stray) reached.add("stray");
      if (p.senders.some((s) => s !== 0))
        reached.add(p.host === "bot" ? "guest" : "mutiny");
      return reached;
    },
    model: (p) => (checkpoint === "prompt" ? answered(p) : hosted(p)),
    driver(p, observe) {
      const lobby = checkpoint === "host" && p.host === "bot";
      voyage(
        5,
        false,
        observe,
        (actor) => {
          type Event = Parameters<typeof actor.send>[0];
          const snapshot = () => actor.getSnapshot();
          const answer = (kind: number, who: number, confirmed: boolean) => {
            const event = {
              type: prompts[kind][1],
              playerId: id(who),
              confirmed,
              searcherId: id(0),
              hostId: id(0),
              captainId: id(0),
            } as Event;
            const notice = denialNotice(snapshot().context, event);
            actor.send(event);
            const value = snapshot().value as { playing?: unknown };
            const open = value.playing === prompts[kind][2];
            observe("prompt", [
              open
                ? value.playing
                : typeof value.playing === "string"
                  ? "closed"
                  : "unexpected",
              notice ?? null,
            ]);
            return !open;
          };
          if (checkpoint === "prompt") {
            if (p.stray) answer(...p.stray);
            actor.send({
              type: prompts[p.prompt][0],
              playerId: id(0),
              targetPlayerId: id(p.target),
            } as Event);
            for (const [who, confirmed] of p.answers)
              if (answer(p.prompt, who, confirmed)) break;
            return;
          }
          if (!lobby)
            actor.send({ type: "DENIAL_OF_COMMAND", playerId: id(4) });
          for (const s of p.senders) {
            actor.send({
              type: p.host === "reset" ? "RESET_GAME" : "ADD_BOT",
              playerId: id(s),
            } as Event);
            observe(
              "host",
              lobby
                ? snapshot().context.players.length
                : snapshot().context.players.find((x) => x.id === id(4))
                    ?.isEliminated,
            );
          }
        },
        0.25,
        lobby,
      );
    },
    check: (_, trace, expected) => check(law, trace, checkpoint, expected),
    calibrations: calibration(law, constructed, checkpoint, wrong),
  });
}
