/**
 * This oracle owns what the server tells the phones in reply to a message:
 * when it announces a started voyage, which joins it turns away and why,
 * whom it tells that a request was declined, the refused Captain claim of a
 * silenced player, whose ritual came after a request that still waits, which code a new lobby gets, what a joining phone is
 * shown, what a connecting phone is sent, and the reply to a message it
 * cannot read. It is checked on the messages each phone receives from
 * `GameServer.onMessage`, which it owns in party/index.ts with
 * `GameServer.onStart`, which restores the seats and sends each phone its
 * view, and `GameServer.onConnect`.
 *
 * ```ts
 * server.onMessage(host, START_GAME) // → every phone gets GAME_STARTED, when the voyage starts
 * server.onMessage(guest, START_GAME) // → no phone gets GAME_STARTED: nothing started
 * server.onMessage(newcomer, JOIN_LOBBY) // → that phone alone gets errors.voyageAlreadyStarted, during a voyage
 * server.onMessage(phone, JOIN_LOBBY as p2 with another secret) // → that phone alone gets errors.seatTaken
 * server.onMessage(target, FLOGGING_CONFIRMATION_RESPONSE no) // → errors.floggingDenied to every phone of the asker
 * ```
 *
 * Why must a refused Start stay quiet? A page loaded before 2026-12-25 that
 * gets GAME_STARTED forgets which results its player closed, so a Captain's
 * Cabin Search result, a flogging reveal or a Feed the Kraken result opens
 * again. A guest's Start, a Start with four seats, or a second Start during a
 * voyage starts nothing, and must not reopen them.
 *
 * Four parts decide the replies. The gate: a voyage starts when the host
 * sends Start in the lobby with five or more seats. The room: a lobby
 * exists once its host created it. The roster: who has a seat, which
 * decides whether a join during a voyage is a return or a newcomer. The
 * holders: which phones hold each seat, by the secret they joined with.
 *
 * For every message, every phone gets GAME_STARTED exactly when that message
 * started a voyage (party/index.ts: "For game start, also send GAME_STARTED";
 * a Start that starts nothing sends none). For every join to a room with no
 * lobby, and every join during a voyage by a player who has no seat, the
 * joining phone alone gets errors.lobbyNotFound or errors.voyageAlreadyStarted
 * with joinRejected, and the roster stays as it was. For every join to a seat
 * that holds another secret or to a bot's seat (Decision by Tuomas Ukkola,
 * GitHub toumas, 2026-12-24), or with no secret, the joining phone alone
 * gets errors.seatTaken or errors.seatSecretRequired with joinRejected, and
 * the roster stays as it was. For every player the host removed, a join to
 * the lobby that their phone makes by itself gets errors.youWereKicked with
 * joinRejected, and the roster stays as it was; no other join gets it, so the
 * player can join again (Decision by Tuomas Ukkola, GitHub toumas,
 * 2026-12-25). For every player without a seat whose phone asks only for the
 * one they had, in the lobby, the join gets errors.seatLeft with joinRejected,
 * and the roster stays as it was: a tab that wakes does not undo a Leave
 * (Decision by Tuomas Ukkola, GitHub toumas, 2026-12-27). For every Captain claim in a Cult Cabin Search
 * by a player who lost their tongue, that phone gets
 * errors.silencedCannotClaimCaptain and the game does not receive the claim
 * (party/index.ts: "Players who have lost their tongue cannot claim Captain");
 * no other message gets it. For every declined flogging or tongue request,
 * each phone that holds the asker's seat, and no other, gets the decline. For
 * every join, a failed write of the seat secrets is logged, and the join still
 * lands. For every created lobby, its code is the room's name in capitals,
 * whatever code the phone sends (party/index.ts: "Inject room code for
 * CREATE_LOBBY events"). For every accepted join, the joining phone is sent
 * its own seat's view. For every message the server cannot read, not JSON or
 * not an object with a text type, the sending phone alone gets Invalid message
 * format, the server logs it once, and the game stays as it was. For every
 * game state a phone is shown, the server has started saving that state first.
 * Cloudflare holds back what a Durable Object sends while a save it started is
 * running, and drops it when the save fails, so no phone sees a move that a
 * restart would lose. For every phone that connects, it is sent exactly one
 * message: the game as a phone with no seat sees it, with no roles
 * (party/index.ts: "Send current state to the connecting client"). For every
 * phone that connects, the game stays as it was. Decision by Tuomas Ukkola
 * (GitHub tuk-solita), 2026-12-20: approved as stated. Decisions by Tuomas
 * Ukkola, GitHub tuk-solita, 2026-12-19.
 *
 * The model replays the gate, the room, the roster and the holders from the
 * messages. Histories send up to sixteen messages from eight phones, as text
 * or as binary, which the server reads as text. Phone n plays seat pn with its
 * own secret, and phone 7 is a second tab that joins as a seated player. Other
 * acts: a join to a seated player's seat with a wrong secret or none, a join
 * as the first bot, a player leaving or removed by the host, a phone that joins again by itself,
 * bots, Starts from anyone, Back to Lobby,
 * flogging and tongue requests that the target's phone answers yes or no right
 * after (it may hold no seat, so the request waits, or answer a request
 * already settled), calling a request off, Captain and Crew claims each in a
 * Cult Cabin Search of their own, server restarts, and messages the server
 * cannot read; seat storage may fail. After each message the driver records
 * which phones got GAME_STARTED, every join refusal, decline, claim refusal
 * and unreadable-message error each phone got, every logged failure to store
 * the seats or to read a message, the roles in the latest view a joining phone
 * got, how many game states a phone got before the server started saving them,
 * and the roster, code and Cult claims a newly connecting phone is shown, how
 * many messages it got, the roles they show, and whether its connecting
 * changed the game.
 *
 * Limits: the role counts stay the table's and the deal automatic, so the
 * gate is the host and five seats; the deal oracle owns the rest of it.
 * Only flogging and tongue requests are made, and a Cult Cabin Search is the
 * only ritual; the dashboard-taps oracle plays the others. A view is told apart by the
 * roles it shows; no ritual runs that would show more. A message of an
 * unknown type is readable: the game ignores it, and one named after
 * XState's own events never reaches it.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { GameServer } from "../index";
import { calibration, check } from "./voyage";

type Socket = { id: string; send: (message: string) => void };
const sockets = new Map<string, Socket>();
let room = "room";
vi.mock("partyserver", () => ({
  Server: class {
    name = room;
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
    getConnections() {
      return sockets.values();
    }
    broadcast(message: string) {
      for (const socket of sockets.values()) socket.send(message);
    }
  },
  routePartykitRequest: async () => null,
}));

const TAB = 7;
const seatOf = (n: number) => `p${n}`;
const SILENCED = "errors.silencedCannotClaimCaptain";
const INVALID = "Invalid message format";
const WAITING = "game.requestWaiting";
const DENIED = {
  flog: "errors.floggingDenied",
  tongue: "errors.offWithTongueDenied",
};
const LOBBY_REFUSALS = ["errors.lobbyNotFound", "errors.voyageAlreadyStarted"];
const SEAT_REFUSALS = ["errors.seatTaken", "errors.seatSecretRequired"];
const KICKED = "errors.youWereKicked";
const LEFT = "errors.seatLeft";

// Messages the server can read that are not a phone's to send: one the game
// does not know, and two of XState's own, which would stop the game for good.
const IGNORED = ['{"type":"NOPE"}', '{"type":"xstate.stop"}', '{"type":"*"}'];

// --- Histories --------------------------------------------------------------

const phone = fc.integer({ min: 0, max: 6 });
const anyPhone = fc.integer({ min: 0, max: TAB });
const act = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({ k: fc.constant("join" as const), phone }),
  },
  {
    weight: 3,
    arbitrary: fc.record({ k: fc.constant("start" as const), phone: anyPhone }),
  },
  fc.record({
    k: fc.constant("create" as const),
    code: fc.constantFrom("HACK", "", "room"),
  }),
  fc.record({ k: fc.constant("tab" as const), seat: phone }),
  fc.record({
    k: fc.constant("steal" as const),
    phone,
    seat: phone,
    secret: fc.constantFrom("bad", "none"),
  }),
  fc.record({ k: fc.constant("leave" as const), phone }),
  fc.record({
    k: fc.constant("kick" as const),
    // Mostly the host's phone.
    phone: fc.constantFrom(0, 0, 0, 1),
    seat: phone,
  }),
  {
    weight: 2,
    arbitrary: fc.record({ k: fc.constant("return" as const), phone }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ k: fc.constant("resume" as const), phone }),
  },
  fc.record({ k: fc.constant("bot" as const) }),
  fc.record({ k: fc.constant("possess" as const), phone }),
  fc.record({ k: fc.constant("back" as const), phone: anyPhone }),
  {
    weight: 3,
    arbitrary: fc.record({
      k: fc.constant("ask" as const),
      kind: fc.constantFrom("flog" as const, "tongue" as const),
      phone: anyPhone,
      target: phone,
      yes: fc.boolean(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      k: fc.constant("claim" as const),
      phone: anyPhone,
      role: fc.constantFrom("CAPTAIN" as const, "CREW" as const),
    }),
  },
  fc.record({ k: fc.constant("cancel" as const), phone: anyPhone }),
  fc.record({ k: fc.constant("restart" as const) }),
  fc.record({
    k: fc.constant("garbage" as const),
    phone: anyPhone,
    text: fc.constantFrom(
      "not json",
      "null",
      "{}",
      "[]",
      "7",
      '{"type":5}',
      '{"type":"START_GAME"}',
      ...IGNORED,
    ),
  }),
);
type Act = typeof act extends fc.Arbitrary<infer T> ? T : never;
const VOYAGE: Act[] = [
  { k: "create", code: "HACK" },
  ...[1, 2, 3, 4].map((phone): Act => ({ k: "join", phone })),
  { k: "start", phone: 0 },
];
const arbitrary = fc.record({
  room: fc.constantFrom("room", "Kraken", "x9"),
  // Half the histories open with a started voyage, so requests, claims and
  // late joins come often.
  voyage: fc.boolean(),
  acts: fc.array(act, { maxLength: 16, size: "max" }),
  // Phones may send a message as binary; the server reads it as text.
  binary: fc.boolean(),
  // Writing the seat secrets to storage fails.
  failing: fc.boolean(),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;
const actsOf = (h: History) => (h.voyage ? [...VOYAGE, ...h.acts] : h.acts);

const create: Act = { k: "create", code: "HACK" };
const joins = (n: number): Act[] =>
  Array.from({ length: n }, (_, i) => ({ k: "join", phone: i + 1 }) as Act);
const start = (p: number): Act => ({ k: "start", phone: p });
const voyage = VOYAGE;
const plain = {
  room: "room" as const,
  binary: false,
  failing: false,
  voyage: false,
};
const cases = {
  started: { ...plain, acts: voyage },
  refusedStart: {
    ...plain,
    acts: [create, ...joins(4), start(1), start(0), start(0), start(2)],
  },
  fewSeats: { ...plain, acts: [create, ...joins(3), start(0)] },
  garbageStart: {
    ...plain,
    acts: [
      create,
      ...joins(4),
      { k: "garbage", phone: 2, text: '{"type":"START_GAME"}' },
      { k: "garbage", phone: 6, text: '{"type":"START_GAME"}' },
    ],
  },
  noLobby: { ...plain, acts: [{ k: "join", phone: 3 }, create] },
  lateJoin: { ...plain, acts: [...voyage, { k: "join", phone: 6 }] },
  rejoin: { ...plain, acts: [...voyage, { k: "join", phone: 2 }] },
  seatTaken: {
    ...plain,
    acts: [
      create,
      ...joins(2),
      { k: "steal", phone: 3, seat: 1, secret: "bad" },
      { k: "steal", phone: 2, seat: 2, secret: "none" },
    ],
  },
  declined: {
    ...plain,
    acts: [
      create,
      ...joins(4),
      { k: "tab", seat: 1 },
      start(0),
      { k: "ask", kind: "flog", phone: 1, target: 2, yes: false },
      { k: "ask", kind: "tongue", phone: TAB, target: 3, yes: false },
    ],
  },
  silenced: {
    ...plain,
    acts: [
      ...voyage,
      { k: "ask", kind: "tongue", phone: 1, target: 2, yes: true },
      { k: "claim", phone: 2, role: "CAPTAIN" },
      { k: "claim", phone: 2, role: "CREW" },
      { k: "claim", phone: 1, role: "CAPTAIN" },
      { k: "cancel", phone: 2 },
    ],
  },
  goneClaim: {
    ...plain,
    acts: [
      create,
      ...joins(5),
      { k: "leave", phone: 5 },
      start(0),
      { k: "claim", phone: 5, role: "CAPTAIN" },
    ],
  },
  failingStorage: { ...plain, failing: true, acts: [create, ...joins(2)] },
  restarted: {
    ...plain,
    room: "Kraken",
    acts: [
      create,
      ...joins(3),
      { k: "bot" },
      start(0),
      { k: "back", phone: 0 },
      start(0),
    ],
  },
  binary: {
    ...plain,
    room: "x9",
    binary: true,
    acts: [create, ...joins(4), start(1), start(0), { k: "join", phone: 6 }],
  },
  // A late "no" to a flogging that already happened declines nothing.
  stale: {
    ...plain,
    acts: [
      ...voyage,
      { k: "ask", kind: "flog", phone: 0, target: 1, yes: true },
      { k: "ask", kind: "flog", phone: 0, target: 1, yes: false },
      { k: "ask", kind: "tongue", phone: 2, target: 3, yes: true },
      { k: "ask", kind: "tongue", phone: 2, target: 3, yes: false },
    ],
  },
  // A removed player's phone comes back by itself: in the lobby, then during
  // the voyage.
  removed: {
    ...plain,
    acts: [
      create,
      ...joins(5),
      { k: "kick", phone: 0, seat: 5 },
      { k: "return", phone: 5 },
      { k: "return", phone: 4 },
      start(0),
      { k: "return", phone: 5 },
    ],
  },
  // A phone that wants only the seat it had: one left, one never sat, one was
  // removed and one still sits.
  gone: {
    ...plain,
    acts: [
      create,
      ...joins(3),
      { k: "leave", phone: 1 },
      { k: "resume", phone: 1 },
      { k: "resume", phone: 6 },
      { k: "kick", phone: 0, seat: 2 },
      { k: "resume", phone: 2 },
      { k: "resume", phone: 3 },
    ],
  },
  // The removed player joins again, and then the phone may come back.
  welcome: {
    ...plain,
    acts: [
      create,
      ...joins(2),
      { k: "kick", phone: 0, seat: 1 },
      { k: "kick", phone: 0, seat: 2 },
      { k: "join", phone: 1 },
      { k: "return", phone: 1 },
      { k: "return", phone: 2 },
    ],
  },
  // Everyone leaves, and the next lobby there knows no removed player.
  emptied: {
    ...plain,
    acts: [
      create,
      ...joins(1),
      { k: "kick", phone: 0, seat: 1 },
      { k: "leave", phone: 0 },
      { k: "return", phone: 1 },
      create,
      { k: "return", phone: 1 },
    ],
  },
  // Messages the server cannot read each get the error.
  unreadable: {
    ...plain,
    acts: [
      create,
      { k: "garbage", phone: 0, text: "{}" },
      { k: "garbage", phone: 1, text: "7" },
      { k: "garbage", phone: 2, text: "not json" },
      { k: "garbage", phone: 0, text: '{"type":"NOPE"}' },
    ],
  },
  // A player forges XState's own events: the voyage goes on for everyone.
  forged: {
    ...plain,
    acts: [
      ...voyage,
      ...IGNORED.map((text): Act => ({ k: "garbage", phone: 2, text })),
      { k: "ask", kind: "flog", phone: 1, target: 3, yes: false },
      { k: "back", phone: 0 },
      { k: "leave", phone: 4 },
    ],
  },
  // A phone joins as the bot, in the lobby and during the voyage.
  possessed: {
    ...plain,
    acts: [
      create,
      ...joins(3),
      { k: "bot" },
      { k: "possess", phone: 5 },
      start(0),
      { k: "possess", phone: 5 },
      { k: "ask", kind: "flog", phone: 5, target: 1, yes: true },
    ],
  },
  // After a restart, a seat still takes only its first secret.
  reboot: {
    ...plain,
    acts: [
      create,
      ...joins(2),
      { k: "restart" },
      { k: "steal", phone: 3, seat: 1, secret: "bad" },
      { k: "join", phone: 1 },
    ],
  },
  // Seat 1's phone is still gone when the host leaves, so seat 2 may start.
  handedOver: {
    ...plain,
    acts: [
      create,
      ...joins(5),
      { k: "restart" },
      { k: "join", phone: 0 },
      { k: "join", phone: 2 },
      { k: "leave", phone: 0 },
      { k: "start", phone: 2 },
    ],
  },
  // The secrets were never stored, so the restarted seat takes the first
  // secret that comes, and its owner is turned away.
  lostSecrets: {
    ...plain,
    failing: true,
    acts: [
      create,
      ...joins(2),
      { k: "restart" },
      { k: "steal", phone: 3, seat: 1, secret: "bad" },
      { k: "join", phone: 1 },
    ],
  },
  // A request whose target has no phone waits; nothing else moves until
  // the host calls it off.
  waiting: {
    ...plain,
    acts: [
      ...voyage,
      { k: "restart" },
      { k: "join", phone: 0 },
      { k: "join", phone: 1 },
      { k: "ask", kind: "flog", phone: 1, target: 2, yes: false },
      { k: "claim", phone: 1, role: "CREW" },
      { k: "cancel", phone: 0 },
      { k: "claim", phone: 1, role: "CREW" },
    ],
  },
  // A ritual tapped while another player's request waits, and again after.
  crossed: {
    ...plain,
    acts: [
      ...voyage,
      { k: "restart" },
      { k: "join", phone: 0 },
      { k: "join", phone: 1 },
      { k: "ask", kind: "tongue", phone: 0, target: 2, yes: true },
      { k: "claim", phone: 1, role: "CREW" },
      { k: "cancel", phone: 0 },
      { k: "claim", phone: 1, role: "CREW" },
    ],
  },
  // A request while another player's waits, and the same one sent twice.
  second: {
    ...plain,
    acts: [
      ...voyage,
      { k: "restart" },
      ...[0, 1].map((phone): Act => ({ k: "join", phone })),
      { k: "ask", kind: "flog", phone: 0, target: 2, yes: true },
      { k: "restart" },
      ...[0, 1].map((phone): Act => ({ k: "join", phone })),
      { k: "ask", kind: "tongue", phone: 1, target: 2, yes: true },
      { k: "ask", kind: "tongue", phone: 0, target: 3, yes: true },
    ],
  },
  again: {
    ...plain,
    acts: [
      ...voyage,
      { k: "restart" },
      { k: "join", phone: 0 },
      { k: "ask", kind: "flog", phone: 0, target: 2, yes: true },
      { k: "ask", kind: "flog", phone: 0, target: 2, yes: true },
    ],
  },
  // Back to Lobby ends the voyage under a waiting request, so a newcomer
  // may join.
  waitingBack: {
    ...plain,
    acts: [
      ...voyage,
      { k: "restart" },
      { k: "join", phone: 0 },
      { k: "ask", kind: "flog", phone: 0, target: 2, yes: false },
      { k: "back", phone: 0 },
      { k: "join", phone: 6 },
    ],
  },
} satisfies Record<string, History>;
type State = keyof typeof cases;

// --- Model ------------------------------------------------------------------

type Step = {
  started: number[];
  refused: [number, string][];
  seat: [number, string][];
  kicked: [number, string][];
  left: [number, string][];
  notice: [number, string][];
  claim: [number, string][];
  late: [number, string][];
  invalid: [number, string][];
  broken: number;
  view: string[] | null;
  roster: string[];
  code: string | null;
  logged: number;
  unsaved: number;
  connect: { types: string[]; roles: string[] };
  still: boolean;
};
type Kind = keyof typeof DENIED;

// Replays the gate, the room, the roster and the holders. A phone is
// connected from its first message on, until the server restarts.
function model(h: History) {
  let phase: "empty" | "lobby" | "playing" = "empty";
  let code: string | null = null;
  const roster: string[] = [];
  const kicked = new Set<string>();
  const holder = new Map<number, string>();
  // Each seat's secret, and the copy the storage keeps across a restart.
  let secrets = new Map<string, string>();
  let stored = new Map<string, string>();
  let bots = 0;
  const used = new Set<Kind>();
  const silenced = new Set<string>();
  // A request waits until its target answers or the asker or host calls it
  // off, or the host ends the voyage; nothing else happens meanwhile.
  let waiting: { kind: Kind; asker: string; target: string } | undefined;
  const open = new Set<number>();
  const steps: Step[] = [];
  const landed: Record<string, string>[] = [];
  // The claims of the latest Cult Cabin Search, which every phone sees.
  let shown: Record<string, string> = {};
  const reach = new Set<State>();
  // The creator hosts. When the host leaves, the next human seat some phone
  // holds hosts, around the table; with none held, the next seat (the host
  // oracle's law).
  let host = "";
  const idle = () => phase === "playing" && waiting === undefined;
  for (const raw of actsOf(h)) {
    // A Start the phone types by hand is a Start.
    const a: Act =
      raw.k === "garbage" && raw.text === '{"type":"START_GAME"}'
        ? { k: "start", phone: raw.phone }
        : raw;
    if (raw !== a) reach.add("garbageStart");
    const from = a.k === "tab" ? TAB : "phone" in a ? a.phone : 0;
    // The driver sends a create only to a room with no code yet, and a
    // tab's join or a stolen join only to a seated player's seat.
    const sent =
      a.k === "create"
        ? code === null
        : a.k === "tab" || a.k === "steal"
          ? roster.includes(seatOf(a.seat))
          : a.k !== "restart";
    if (sent) open.add(from);
    if (a.k === "ask") open.add(a.target);
    const step: Step = {
      started: [],
      refused: [],
      seat: [],
      kicked: [],
      left: [],
      notice: [],
      claim: [],
      late: [],
      invalid: [],
      broken: 0,
      view: null,
      roster: [],
      code: null,
      logged: 0,
      unsaved: 0,
      connect: { types: ["STATE_UPDATE"], roles: [] },
      still: true,
    };
    const mine = holder.get(from);
    const seated = mine !== undefined && roster.includes(mine);
    // A seat takes only the secret it first registered.
    const enter = (seat: string, secret: string | undefined) => {
      const kept = secrets.get(seat);
      if (!secret) {
        step.seat.push([from, "errors.seatSecretRequired"]);
        reach.add("seatTaken");
      } else if (kept !== undefined && kept !== secret) {
        step.seat.push([from, "errors.seatTaken"]);
        reach.add("seatTaken");
      } else {
        if (a.k === "steal") reach.add("lostSecrets");
        secrets.set(seat, secret);
        holder.set(from, seat);
        if (!roster.includes(seat)) roster.push(seat);
        if (kicked.delete(seat)) reach.add("welcome");
        // The phone sees its own seat: its own role once dealt, no other.
        step.view = phase === "playing" ? [seat] : [];
        if (h.failing) {
          step.logged = 1;
          reach.add("failingStorage");
        } else stored = new Map(secrets);
      }
    };
    switch (a.k) {
      case "create":
        if (sent) {
          phase = "lobby";
          code = h.room.toUpperCase();
          enter(seatOf(0), "secret-0");
          host = seatOf(0);
        }
        break;
      case "join":
      case "return":
      case "resume": {
        const seat = seatOf(a.phone);
        if (phase === "empty") {
          step.refused.push([from, "errors.lobbyNotFound"]);
          reach.add("noLobby");
        } else if (phase === "playing" && !roster.includes(seat)) {
          step.refused.push([from, "errors.voyageAlreadyStarted"]);
          reach.add("lateJoin");
        } else if (a.k !== "join" && kicked.has(seat)) {
          step.kicked.push([from, KICKED]);
          reach.add("removed");
        } else if (a.k === "resume" && !roster.includes(seat)) {
          step.left.push([from, LEFT]);
          reach.add("gone");
        } else {
          if (phase === "playing") reach.add("rejoin");
          enter(seat, `secret-${a.phone}`);
        }
        break;
      }
      case "tab":
        if (sent) enter(seatOf(a.seat), `secret-${a.seat}`);
        break;
      case "steal":
        if (sent) enter(seatOf(a.seat), a.secret === "bad" ? "bad" : undefined);
        break;
      case "possess":
        // No phone takes the first bot's seat, whether or not it sits.
        if (phase === "empty")
          step.refused.push([from, "errors.lobbyNotFound"]);
        else if (phase === "playing" && !roster.includes("bot-1"))
          step.refused.push([from, "errors.voyageAlreadyStarted"]);
        else {
          step.seat.push([from, "errors.seatTaken"]);
          if (roster.includes("bot-1")) reach.add("possessed");
        }
        break;
      case "leave":
        // A player may leave the lobby, or the voyage between actions.
        if (seated && (phase === "lobby" || idle())) {
          const at = roster.indexOf(mine);
          roster.splice(at, 1);
          if (mine === host) {
            const next = [...roster.slice(at), ...roster.slice(0, at)];
            const held = [...holder.values()];
            host = next.find((seat) => held.includes(seat)) ?? next[0];
            if (host !== next[0]) reach.add("handedOver");
          }
          if (roster.length === 0) {
            if (kicked.size > 0) reach.add("emptied");
            phase = "empty";
            code = null;
            kicked.clear();
          }
        }
        break;
      case "kick": {
        // The host removes another player, in the lobby only.
        const seat = seatOf(a.seat);
        const at = roster.indexOf(seat);
        if (phase === "lobby" && seated && mine === host && seat !== host)
          if (at >= 0) {
            roster.splice(at, 1);
            kicked.add(seat);
          }
        break;
      }
      case "bot":
        if (phase === "lobby" && seated && mine === host)
          roster.push(`bot-${++bots}`);
        break;
      case "start":
        if (
          phase === "lobby" &&
          seated &&
          mine === host &&
          roster.length >= 5
        ) {
          phase = "playing";
          step.started = [...open].sort();
          if (bots > 0 || reach.has("started")) reach.add("restarted");
          reach.add("started");
        } else if (seated) {
          reach.add(
            phase === "lobby" && mine === host ? "fewSeats" : "refusedStart",
          );
        }
        break;
      case "back":
        // It ends the voyage, and a waiting request with it.
        if (phase === "playing" && seated && mine === host) {
          if (waiting) reach.add("waitingBack");
          waiting = undefined;
          phase = "lobby";
          shown = {};
          used.clear();
          silenced.clear();
        }
        break;
      case "ask": {
        // Any player in the voyage may ask another; a tongue only of a
        // player who still has one. The target's phone answers at once.
        const target = seatOf(a.target);
        // The second of two taps on one request is not late.
        if (waiting && mine)
          if (waiting.asker === mine && waiting.target === target)
            reach.add("again");
          else {
            step.late.push([from, WAITING]);
            reach.add("second");
          }
        if (
          idle() &&
          seated &&
          roster.includes(target) &&
          target !== mine &&
          !used.has(a.kind) &&
          !(a.kind === "tongue" && silenced.has(target))
        )
          waiting = { kind: a.kind, asker: mine, target };
        if (
          waiting?.kind === a.kind &&
          holder.get(a.target) === waiting.target &&
          roster.includes(waiting.target)
        ) {
          if (a.yes) {
            used.add(a.kind);
            if (a.kind === "tongue") silenced.add(waiting.target);
          } else {
            for (const [p, seat] of [...holder.entries()].sort(
              ([x], [y]) => x - y,
            ))
              if (seat === waiting.asker) step.notice.push([p, DENIED[a.kind]]);
            reach.add("declined");
          }
          waiting = undefined;
        } else if (waiting) reach.add("waiting");
        else if (!a.yes && used.has(a.kind)) reach.add("stale");
        break;
      }
      case "cancel":
        if (waiting && seated && (mine === waiting.asker || mine === host))
          waiting = undefined;
        break;
      case "claim": {
        // The driver opens a Cult Cabin Search for the claim when two or
        // more seats could claim, and calls it off after.
        const refused = a.role === "CAPTAIN" && seated && silenced.has(mine);
        const searching = idle() && seated && roster.length >= 2;
        if (refused) reach.add("silenced");
        if (mine && !seated) reach.add("goneClaim");
        if (refused) step.claim.push([from, SILENCED]);
        // The search is a ritual, and the open request got there first.
        if (waiting && mine && roster.length >= 2) {
          step.late.push([from, WAITING]);
          reach.add("crossed");
        }
        if (searching) shown = refused ? {} : { [mine]: a.role };
        landed.push(shown);
        break;
      }
      case "restart":
        // The phones are gone; the storage keeps the game and the secrets.
        if (phase !== "empty") reach.add("reboot");
        secrets = new Map(stored);
        holder.clear();
        open.clear();
        break;
      case "garbage":
        if (raw.k === "garbage" && IGNORED.includes(raw.text)) {
          if (raw.text !== IGNORED[0] && phase === "playing" && seated)
            reach.add("forged");
        } else {
          step.invalid.push([from, INVALID]);
          step.broken = 1;
          reach.add("unreadable");
        }
        break;
    }
    step.roster = [...roster];
    step.code = code;
    steps.push(step);
  }
  if (h.binary && actsOf(h).length > 0) reach.add("binary");
  return { steps, landed, reach: [...reach] };
}

// --- Driver -----------------------------------------------------------------

// In-memory durable storage; writing the seat secrets fails when asked. It
// keeps the last game the server started to save, as Cloudflare's output
// gate does: what a phone is sent waits for that save.
function storage(failing: boolean) {
  const data = new Map<string, unknown>();
  return {
    saving: undefined as string | undefined,
    get: async (key: string) => structuredClone(data.get(key)),
    async put(key: string, value: unknown) {
      if (key === "gameSnapshot") this.saving = JSON.stringify(value);
      if (failing && key === "seatSecrets") throw new Error("storage down");
      data.set(key, structuredClone(value));
    },
  };
}

type Message = {
  type: string;
  message?: string;
  joinRejected?: boolean;
  snapshot?: { context: { assignments?: Record<string, string> } };
};
type Observe = (checkpoint: string, value: unknown) => void;
async function driver(h: History, observe: Observe) {
  const logged: unknown[][] = [];
  const quiet = [
    vi.spyOn(console, "log").mockImplementation(() => {}),
    vi.spyOn(console, "error").mockImplementation((...args) => {
      logged.push(args);
    }),
  ];
  let tick = 1_700_000_000_000;
  const now = vi.spyOn(Date, "now").mockImplementation(() => tick++);
  sockets.clear();
  room = h.room;
  const inbox = new Map<number, Message[]>();
  const disk = storage(h.failing);
  // Let the storage writes settle.
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  // The running server, from the moment it starts; and how many game states
  // the phones got before the server started saving them.
  let live: GameServer | undefined;
  let unsaved = 0;
  const counted = (raw: string) => {
    if (JSON.parse(raw).type !== "STATE_UPDATE") return;
    const game = (
      live as unknown as { gameActor: { getPersistedSnapshot(): unknown } }
    ).gameActor.getPersistedSnapshot();
    if (disk.saving !== JSON.stringify(game)) unsaved++;
  };
  try {
    const boot = async () => {
      const server = new GameServer({ storage: disk } as never, {} as never);
      live = server;
      await server.onStart();
      return server;
    };
    let server = await boot();
    const open = async (p: number) => {
      const key = `c${p}`;
      if (!sockets.has(key)) {
        inbox.set(p, []);
        const socket = {
          id: key,
          send: (raw: string) => {
            counted(raw);
            inbox.get(p)?.push(JSON.parse(raw));
          },
        };
        sockets.set(key, socket);
        await server.onConnect(socket as never, {} as never);
      }
      return sockets.get(key) as Socket;
    };
    const send = async (p: number, message: object | string) => {
      const text =
        typeof message === "string" ? message : JSON.stringify(message);
      await server.onMessage(
        (await open(p)) as never,
        h.binary
          ? (new TextEncoder().encode(text).buffer as ArrayBuffer)
          : text,
      );
      await settle();
    };
    const join = (p: number, seat: number, secret?: string, more = {}) =>
      send(p, {
        ...more,
        type: "JOIN_LOBBY",
        playerId: seatOf(seat),
        playerName: seatOf(seat),
        playerPhoto: null,
        ...(secret === undefined ? {} : { secret }),
      });
    // What a phone that connects now is shown, how many messages it gets,
    // the roles they show, and whether its connecting changed the game.
    const game = () =>
      JSON.stringify(
        (
          server as unknown as {
            gameActor: { getPersistedSnapshot(): unknown };
          }
        ).gameActor.getPersistedSnapshot(),
      );
    const look = async () => {
      let shown = {
        roster: [] as string[],
        code: null as string | null,
        claims: {} as Record<string, string>,
        connect: { types: [] as string[], roles: [] as string[] },
        still: true,
      };
      const eye = {
        id: "eye",
        send: (raw: string) => {
          counted(raw);
          const { type, snapshot } = JSON.parse(raw);
          const types = [...shown.connect.types, type];
          const { context } = snapshot;
          shown = {
            ...shown,
            roster: context.players.map((p: { id: string }) => p.id),
            code: context.code || null,
            claims: context.cabinSearchStatus?.claims ?? {},
            connect: {
              types,
              roles: Object.keys(context.assignments ?? {}).sort(),
            },
          };
        },
      };
      const before = game();
      await server.onConnect(eye as never, {} as never);
      return { ...shown, still: game() === before };
    };
    for (const a of actsOf(h)) {
      for (const messages of inbox.values()) messages.length = 0;
      logged.length = 0;
      unsaved = 0;
      const seated = async (seat: number) =>
        (await look()).roster.includes(seatOf(seat));
      switch (a.k) {
        case "create":
          if ((await look()).code === null)
            await send(0, {
              type: "CREATE_LOBBY",
              playerId: seatOf(0),
              playerName: seatOf(0),
              playerPhoto: null,
              secret: "secret-0",
              code: a.code,
            });
          break;
        case "join":
          await join(a.phone, a.phone, `secret-${a.phone}`);
          break;
        case "return":
          await join(a.phone, a.phone, `secret-${a.phone}`, {
            returning: true,
          });
          break;
        case "resume":
          await join(a.phone, a.phone, `secret-${a.phone}`, {
            returning: true,
            seatedOnly: true,
          });
          break;
        case "kick":
          await send(a.phone, {
            type: "KICK_PLAYER",
            targetPlayerId: seatOf(a.seat),
          });
          break;
        case "tab":
          if (await seated(a.seat)) await join(TAB, a.seat, `secret-${a.seat}`);
          break;
        case "steal":
          if (await seated(a.seat))
            await join(a.phone, a.seat, a.secret === "bad" ? "bad" : undefined);
          break;
        case "possess":
          await send(a.phone, {
            type: "JOIN_LOBBY",
            playerId: "bot-1",
            playerName: "Bot 1",
            playerPhoto: null,
            secret: `secret-${a.phone}`,
          });
          break;
        case "leave":
          await send(a.phone, { type: "LEAVE_LOBBY" });
          break;
        case "start":
          await send(a.phone, { type: "START_GAME" });
          break;
        case "bot":
          await send(0, { type: "ADD_BOT" });
          break;
        case "back":
          await send(a.phone, { type: "BACK_TO_LOBBY" });
          break;
        case "ask": {
          const flog = a.kind === "flog";
          await send(a.phone, {
            type: flog ? "FLOGGING_REQUEST" : "OFF_WITH_TONGUE_REQUEST",
            targetPlayerId: seatOf(a.target),
          });
          await send(a.target, {
            type: flog
              ? "FLOGGING_CONFIRMATION_RESPONSE"
              : "OFF_WITH_TONGUE_RESPONSE",
            confirmed: a.yes,
            ...(flog ? { hostId: "" } : { captainId: "" }),
          });
          break;
        }
        case "cancel":
          // A stray role on another message claims nothing.
          await send(a.phone, {
            type: "CANCEL_REMOVAL_REQUEST",
            role: "CAPTAIN",
          });
          break;
        case "claim": {
          const search = (await look()).roster.length >= 2;
          if (search) await send(a.phone, { type: "START_CULT_CABIN_SEARCH" });
          await send(a.phone, {
            type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
            role: a.role,
          });
          observe("landed", (await look()).claims);
          if (search) await send(a.phone, { type: "CANCEL_CULT_CABIN_SEARCH" });
          break;
        }
        case "restart":
          // As on Cloudflare: the old phones are simply gone.
          sockets.clear();
          inbox.clear();
          server = await boot();
          break;
        case "garbage":
          await send(a.phone, a.text);
          break;
      }
      const got = [...inbox.entries()].sort(([x], [y]) => x - y);
      const errors = (keep: (m: Message) => boolean) =>
        got.flatMap(([p, m]) =>
          m
            .filter((x) => x.type === "ERROR" && keep(x))
            .map((x) => [p, x.message]),
        );
      observe(
        "started",
        got
          .filter(([, m]) => m.some((x) => x.type === "GAME_STARTED"))
          .map(([p]) => p),
      );
      observe(
        "refused",
        errors(
          (m) => !!m.joinRejected && LOBBY_REFUSALS.includes(`${m.message}`),
        ),
      );
      observe(
        "seat",
        errors(
          (m) => !!m.joinRejected && SEAT_REFUSALS.includes(`${m.message}`),
        ),
      );
      observe(
        "kicked",
        errors((m) => !!m.joinRejected && m.message === KICKED),
      );
      observe(
        "left",
        errors((m) => !!m.joinRejected && m.message === LEFT),
      );
      observe(
        "claim",
        errors((m) => m.message === SILENCED),
      );
      observe(
        "late",
        errors((m) => m.message === WAITING),
      );
      observe(
        "invalid",
        errors((m) => m.message === INVALID),
      );
      observe(
        "broken",
        logged.filter((args) => String(args[0]).includes("handling message"))
          .length,
      );
      // The latest state the joining phone got, by whose roles it shows; a
      // turned-away phone is judged by its refusal alone.
      const joiner =
        a.k === "create"
          ? 0
          : a.k === "tab"
            ? TAB
            : ["join", "return", "resume", "steal", "possess"].includes(a.k)
              ? (a as { phone: number }).phone
              : undefined;
      const heard = joiner === undefined ? [] : (inbox.get(joiner) ?? []);
      const states = heard.some((m) => m.joinRejected)
        ? []
        : heard.filter((m) => m.type === "STATE_UPDATE");
      const last = states.at(-1)?.snapshot?.context.assignments;
      observe("view", states.length ? Object.keys(last ?? {}).sort() : null);
      observe(
        "notice",
        errors((m) => Object.values(DENIED).includes(`${m.message}`)),
      );
      observe(
        "logged",
        logged.filter((args) => String(args[0]).includes("persisting seats"))
          .length,
      );
      const seen = await look();
      observe("unsaved", unsaved);
      observe("connect", seen.connect);
      observe("still", seen.still);
      observe("roster", seen.roster);
      observe("code", seen.code);
    }
  } catch (error) {
    observe("error", String(error));
  } finally {
    await settle();
    for (const spy of quiet) spy.mockRestore();
    now.mockRestore();
    sockets.clear();
  }
}

// --- Laws -------------------------------------------------------------------

const decision = "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-19: ";
type Field = keyof Step | "landed";
const laws: [string, Field[], string, string, State, unknown][] = [
  [
    "server-started",
    ["started"],
    "For every message, every phone gets GAME_STARTED exactly when that message started a voyage.",
    `party/index.ts: "For game start, also send GAME_STARTED"; a page loaded before 2026-12-25 reopens closed results on it. ${decision}a Start that starts nothing sends no GAME_STARTED.`,
    "refusedStart",
    [0, 1, 2],
  ],
  [
    "server-join",
    ["refused", "roster"],
    "For every join to a room with no lobby, and every join during a voyage by a player who has no seat, the joining phone alone gets errors.lobbyNotFound or errors.voyageAlreadyStarted with joinRejected, and the roster stays as it was.",
    `party/index.ts, onMessage: missingLobby and newPlayerInGame. ${decision}approved as stated.`,
    "lateJoin",
    [],
  ],
  [
    "server-seat",
    ["seat", "roster"],
    "For every join to a seat that holds another secret, to a bot's seat, or with no secret, the joining phone alone gets errors.seatTaken or errors.seatSecretRequired with joinRejected, and the roster stays as it was.",
    `party/identity.ts, admit; party/oracles/identity.oracle.test.ts, identity-join. ${decision}the phone is told why it was turned away. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: no phone holds a bot's seat.`,
    "seatTaken",
    [],
  ],
  [
    "server-kicked",
    ["kicked", "roster"],
    "For every player the host removed, a join to the lobby that their phone makes by itself, on reconnecting or reopening, gets errors.youWereKicked with joinRejected, and the roster stays as it was; no other join gets it.",
    "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-25: reconnecting or reopening the app never gives a kicked player the seat back; only joining again does.",
    "removed",
    [],
  ],
  [
    "server-left",
    ["left", "roster"],
    "For every join that asks only for the seat the player has, by a player who has none in the lobby and was not removed, that phone gets errors.seatLeft with joinRejected, and the roster stays as it was; no other join gets it.",
    "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: for every Leave, the seat stays gone until the player joins that lobby again, even if another tab still had the lobby open.",
    "gone",
    [],
  ],
  [
    "server-silenced",
    ["claim", "landed"],
    "For every Captain claim by a player who lost their tongue, that phone gets errors.silencedCannotClaimCaptain and the game does not receive the claim; no other message gets it.",
    `party/index.ts: "Players who have lost their tongue cannot claim Captain in Cult Cabin Search". ${decision}approved as stated.`,
    "silenced",
    [],
  ],
  [
    "server-late",
    ["late"],
    "For every ritual a player starts, and every request they make, while another request waits for its answer, that phone alone gets game.requestWaiting; no other message gets it.",
    "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-28: for every ritual a player starts, it begins or their screen says why not, also when another player's request got there first. The same, 2026-12-29: for every request a player sends from a player list, the picked player is asked, or the sender's screen closes, shows what began instead, or says why not, also when something else reached the table first.",
    "crossed",
    [],
  ],
  [
    "server-notice",
    ["notice"],
    "For every declined flogging or tongue request, each phone that holds the asker's seat, and no other, gets the decline.",
    `party/index.ts: "Tell the asker when the prompted player declines"; party/machine/prompts.ts, denialNotice. ${decision}approved as stated.`,
    "declined",
    [],
  ],
  [
    "server-storage",
    ["logged", "roster"],
    "For every join, a failed write of the seat secrets is logged, and the join still lands.",
    `party/index.ts: .catch((error) => console.error("Error persisting seats:", error)). ${decision}approved as stated.`,
    "failingStorage",
    0,
  ],
  [
    "server-unreadable",
    ["invalid", "broken", "roster"],
    "For every message the server cannot read (not JSON, or not an object with a text type), the sending phone alone gets the error Invalid message format, the server logs it once, and the game stays as it was.",
    `${decision}every unreadable message gets the error and is logged, so a buggy or outdated phone shows up in the server log.`,
    "unreadable",
    [],
  ],
  [
    "server-view",
    ["view"],
    "For every accepted join, the joining phone is sent its own seat's view: its own role once the roles are dealt, and no other.",
    `${decision}a joining phone is shown its own seat at once, even when nothing in the game changed.`,
    "rejoin",
    [],
  ],
  [
    "server-saved",
    ["unsaved"],
    "For every game state a phone is shown, the server has started saving that state first.",
    `Cloudflare, Durable Objects (blog.cloudflare.com/durable-objects-easy-fast-correct-choose-three): outgoing messages wait for a save in progress and are dropped if it fails. ${decision}no phone may see a move that a restart would lose.`,
    "rejoin",
    1,
  ],
  [
    "server-connect",
    ["connect"],
    "For every phone that connects, it is sent exactly one message: the game as a phone with no seat sees it, with no roles.",
    `party/index.ts: "Send current state to the connecting client". ${decision.replace("2026-12-19", "2026-12-20")}approved as stated.`,
    "rejoin",
    { types: ["STATE_UPDATE", "STATE_UPDATE"], roles: ["p0"] },
  ],
  [
    "server-connect-quiet",
    ["still"],
    "For every phone that connects, the game stays as it was.",
    `${decision.replace("2026-12-19", "2026-12-20")}approved as stated.`,
    "rejoin",
    false,
  ],
  [
    "server-code",
    ["code"],
    "For every created lobby, its code is the room's name in capitals, whatever code the phone sends.",
    `party/index.ts: "Inject room code for CREATE_LOBBY events". ${decision}approved as stated.`,
    "restarted",
    "HACK",
  ],
];

const expectedFor = (m: ReturnType<typeof model>, field: Field) =>
  field === "landed" ? m.landed : m.steps.map((s) => s[field]);

for (const [law, fields, statement, authority, at, wrong] of laws) {
  oracleProperty<History, ReturnType<typeof model>>({
    id: law,
    owns: [
      "party/index.ts#GameServer.onMessage",
      "party/index.ts#GameServer.onStart",
      "party/index.ts#GameServer.onConnect",
      "party/machine/prompts.ts#isTooLate",
    ],
    law: {
      statement,
      authority,
      limits:
        "Table role counts and an automatic deal: the gate is the host and five seats. Only flogging and tongue requests are made, and a Cult Cabin Search is the only ritual. A view is told apart by the roles it shows. A message of an unknown type is readable, and the game ignores it.",
    },
    histories: histories(),
    model,
    reached: (_, __, expected) => expected.reach,
    driver,
    check: (_, trace, expected) => {
      for (const field of fields) {
        const verdict = check(law, trace, field, expectedFor(expected, field));
        if (verdict.kind === "violation") return verdict;
      }
      return check(law, trace, "error", []);
    },
    calibrations: calibration(law, at, fields[0], wrong),
  });
}

function histories() {
  return {
    arbitrary,
    runs: 50,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([name, value]) => ({
      name,
      enters: [name],
      build: (): History => value as History,
    })),
  };
}
