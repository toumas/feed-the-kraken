/**
 * This oracle owns what a dropped phone does to a voyage: nothing, apart from
 * its player's Online badge, which reads Online exactly when a phone holds
 * the seat. It owns GameServer's onClose and leave, identity.ts,
 * markPlayersOffline in snapshot.ts and setOnline in gameMachine.
 *
 * ```ts
 * server.onClose(phone) // → its seat shows Offline, unless another tab holds it
 * server.onMessage(phone, JOIN_LOBBY) // → Online again; the game as if it never dropped
 * new GameServer(ctx, env).onStart() // → every seat Offline until its phone rejoins; bots Online
 * server.onMessage(tab, JOIN_LOBBY as another seat) // → the seat the tab held shows Offline
 * ```
 *
 * Why does a restart need a rule of its own? The old server goes away
 * without closing anyone's socket, so no disconnect ever arrives, and the
 * saved game still says every seat is Online. A phone asleep in a pocket
 * through a deploy would show Online for the rest of the voyage, while every
 * ready check and removal request waits for it.
 *
 * Three parts decide the badge: the phones, each holding at most one seat;
 * the saved game, which a restart reloads before any phone is back; and the
 * bots, which no phone holds.
 * For every voyage, a phone dropping and coming back, at any step and with
 * any name and photo, leaves the game the same as the voyage without the
 * drop, apart from the badge (party/machine/presence.test.ts, "tracks
 * connections without resetting the action"; Decision by Tuomas Ukkola,
 * GitHub tuk-solita, 2026-12-18: every ready check waits for offline players,
 * and a rejoin keeps the seat's profile).
 * For every sequence of phones joining, closing, reconnecting and server
 * restarts, each player's seat shows Online exactly when an open phone holds
 * it, and every bot shows Online. Decision by Tuomas Ukkola (GitHub
 * tuk-solita), 2026-12-18: Online means a phone is connected; bots always
 * show Online. A phone reconnects with the connection id it had before
 * (PartySocket's _pk), and its old connection may close before the new one
 * opens or after the new one has rejoined; either way the phone keeps its
 * seat. Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: a
 * reconnecting phone keeps its seat, whichever the server hears first.
 * For every connection that closes while no badge changes (it held no seat,
 * or another open connection holds its seat), the phones are sent nothing.
 * For every request, the worker answers with the room's own answer, or 404
 * Not Found when the address names no room. Decisions by Tuomas Ukkola
 * (GitHub tuk-solita), 2026-12-20.
 * None ever throws.
 *
 * The voyage law plays each history twice on six seats, with Math.random,
 * Date.now and the clock fixed: it sets a scene (the lobby, role picks, a
 * pending request, each ritual's phases), then random steps, and only the
 * first run drops and returns phones. After every step both runs record the
 * state and the context without isOnline, and the check requires them equal.
 * The badge law runs the real GameServer over an in-memory partyserver and
 * storage, with six phones and seats p0 to p5. A restart may find a game
 * saved before 2026-12-25, with no results and no list of removed players. Each phone connects through
 * the worker's fetch with its own id in _pk, and the stand-in names the
 * connection and files it by name as partyserver does. A restart is a new
 * server on the same storage whose old phones are simply gone, as on
 * Cloudflare. After
 * every step a fresh phone connects and reads the roster it is sent; the
 * model predicts each badge from the phones it keeps open.
 *
 * Limits: every join carries its seat's own secret (identity.oracle owns the
 * secrets); nobody leaves or is kicked; the badge law starts no ritual, so
 * no timer runs on the server's real clock. The law owns onMessage with the
 * server oracle, which judges its replies; it drives onStart without owning
 * it, since onStart builds the actor from the whole game machine, so its
 * call to markPlayersOffline is run but not mutated. Decision by Tuomas
 * Ukkola (GitHub tuk-solita), 2026-12-19: a phone joining as another seat
 * leaves its old seat, which goes offline when no other phone holds it.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import worker, { GameServer } from "../index";
import { calibration, id, voyage } from "./voyage";

const decision = "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: ";

// --- The voyage law ---------------------------------------------------------

const SEATS = 6;
const scenes = [
  "lobby",
  "roleSelection",
  "idle",
  "captainSearch",
  "removal",
  "conversion",
  "conversionQuiz",
  "cultSetup",
  "cultQuiz",
  "gunsWaiting",
  "gunsAllocation",
] as const;
type Scene = (typeof scenes)[number];
const kinds = [
  "START_GAME",
  "SELECT_ROLE",
  "CONFIRM_ROLE",
  "CABIN_SEARCH_REQUEST",
  "CABIN_SEARCH_RESPONSE",
  "FLOGGING_REQUEST",
  "FLOGGING_CONFIRMATION_RESPONSE",
  "FEED_THE_KRAKEN_REQUEST",
  "FEED_THE_KRAKEN_RESPONSE",
  "OFF_WITH_TONGUE_REQUEST",
  "OFF_WITH_TONGUE_RESPONSE",
  "CANCEL_REMOVAL_REQUEST",
  "START_CONVERSION",
  "RESPOND_CONVERSION",
  "SUBMIT_CONVERSION_ACTION",
  "START_CULT_CABIN_SEARCH",
  "CLAIM_CULT_CABIN_SEARCH_ROLE",
  "CANCEL_CULT_CABIN_SEARCH",
  "SUBMIT_CULT_CABIN_SEARCH_ACTION",
  "START_CULT_GUNS_STASH",
  "CONFIRM_CULT_GUNS_STASH_READY",
  "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION",
  "SUBMIT_CULT_GUNS_STASH_ACTION",
  "CANCEL_CULT_GUNS_STASH",
  "DENIAL_OF_COMMAND",
  "BACK_TO_LOBBY",
  "RESET_GAME",
  // Not a message: 31 seconds pass in both runs.
  "TICK",
] as const;
type Kind = (typeof kinds)[number];
// A step's phone `drop` goes before its message; it comes `back` after it,
// with a new name and photo when `renamed`.
type Step = {
  kind: Kind;
  by: number;
  target: number;
  flag: number;
  drop: number | null;
  back: boolean;
  renamed: boolean;
};
type Voyage = { scene: Scene; steps: Step[] };

const seat = fc.integer({ min: 0, max: SEATS - 1 });
const voyages: fc.Arbitrary<Voyage> = fc.record({
  scene: fc.constantFrom(...scenes),
  steps: fc.array(
    fc.record({
      kind: fc.constantFrom(...kinds),
      by: seat,
      target: seat,
      flag: fc.integer({ min: 0, max: 3 }),
      drop: fc.option(seat, { nil: null }),
      back: fc.boolean(),
      renamed: fc.boolean(),
    }),
    { maxLength: 10, size: "max" },
  ),
});

const cabinRoles = ["CAPTAIN", "NAVIGATOR", "LIEUTENANT", "CREW"] as const;
const picks = ["SAILOR", "PIRATE", "CULT_LEADER", "SAILOR"] as const;
const answer = (flag: number) => "abcd"[flag];

// The message a step sends, stamped with its seat as the server does.
function message({ kind, by, target, flag }: Step) {
  const playerId = id(by);
  const to = id(target);
  const yes = flag % 2 === 1;
  switch (kind) {
    case "CABIN_SEARCH_REQUEST":
    case "FLOGGING_REQUEST":
    case "FEED_THE_KRAKEN_REQUEST":
    case "OFF_WITH_TONGUE_REQUEST":
      return { type: kind, playerId, targetPlayerId: to };
    case "CABIN_SEARCH_RESPONSE":
      return { type: kind, playerId, searcherId: to, confirmed: yes };
    case "FLOGGING_CONFIRMATION_RESPONSE":
      return { type: kind, playerId, hostId: to, confirmed: yes };
    case "FEED_THE_KRAKEN_RESPONSE":
    case "OFF_WITH_TONGUE_RESPONSE":
      return { type: kind, playerId, captainId: to, confirmed: yes };
    case "START_CONVERSION":
    case "START_CULT_CABIN_SEARCH":
    case "START_CULT_GUNS_STASH":
      return { type: kind, initiatorId: playerId };
    case "RESPOND_CONVERSION":
      return { type: kind, playerId, accept: yes };
    case "SUBMIT_CONVERSION_ACTION":
      return yes
        ? { type: kind, playerId, action: "ANSWER_QUIZ", answer: answer(flag) }
        : { type: kind, playerId, action: "PICK_PLAYER", targetId: to };
    case "CLAIM_CULT_CABIN_SEARCH_ROLE":
      return { type: kind, playerId, role: cabinRoles[flag] };
    case "SUBMIT_CULT_CABIN_SEARCH_ACTION":
    case "SUBMIT_CULT_GUNS_STASH_ACTION":
      return { type: kind, playerId, answer: answer(flag) };
    case "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION":
      return { type: kind, playerId, distribution: { [to]: flag } };
    case "SELECT_ROLE":
      return { type: kind, playerId, role: picks[flag] };
    default:
      return { type: kind, playerId };
  }
}

// The messages that set each scene, sent by every seat in both runs. Role
// picks deal six seats as three Sailors, two Pirates and the Cult Leader.
function scene(name: Scene) {
  const all = [...Array(SEATS).keys()].map(id);
  const cabin = { type: "START_CULT_CABIN_SEARCH", initiatorId: id(0) };
  const guns = { type: "START_CULT_GUNS_STASH", initiatorId: id(0) };
  const conversion = { type: "START_CONVERSION", initiatorId: id(0) };
  return {
    lobby: [],
    roleSelection: [],
    idle: [],
    captainSearch: [
      { type: "CABIN_SEARCH_REQUEST", playerId: id(0), targetPlayerId: id(1) },
    ],
    removal: [
      {
        type: "FEED_THE_KRAKEN_REQUEST",
        playerId: id(0),
        targetPlayerId: id(1),
      },
    ],
    conversion: [conversion],
    conversionQuiz: [
      conversion,
      ...all.map((p) => ({
        type: "RESPOND_CONVERSION",
        playerId: p,
        accept: true,
      })),
    ],
    cultSetup: [cabin],
    cultQuiz: [
      cabin,
      ...all.map((p, i) => ({
        type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
        playerId: p,
        role: cabinRoles[Math.min(i, 3)],
      })),
    ],
    gunsWaiting: [guns],
    gunsAllocation: [
      guns,
      ...all.map((p) => ({
        type: "CONFIRM_CULT_GUNS_STASH_READY",
        playerId: p,
      })),
    ],
  }[name];
}

// Both runs play the same voyage; only the first drops and returns phones.
// Each records the state and the context without isOnline after every step.
function sail(
  h: Voyage,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
  try {
    for (const [checkpoint, drops] of [
      ["with", true],
      ["without", false],
    ] as const) {
      voyage(
        SEATS,
        h.scene === "roleSelection",
        observe,
        (actor, clock) => {
          type Event = Parameters<typeof actor.send>[0];
          const record = () => {
            const snap = actor.getSnapshot();
            const context = JSON.parse(JSON.stringify(snap.context));
            for (const p of context.players) delete p.isOnline;
            observe(checkpoint, [snap.value, context]);
          };
          for (const event of scene(h.scene)) actor.send(event as Event);
          record();
          for (const s of h.steps) {
            if (drops && s.drop !== null)
              actor.send({ type: "PLAYER_DISCONNECTED", playerId: id(s.drop) });
            if (s.kind === "TICK") clock.increment(31_000);
            else actor.send(message(s) as Event);
            if (drops && s.drop !== null && s.back)
              actor.send({
                type: "JOIN_LOBBY",
                playerId: id(s.drop),
                playerName: s.renamed ? "Renamed" : id(s.drop),
                playerPhoto: s.renamed ? "photo" : null,
              });
            record();
          }
        },
        0.25,
        h.scene === "lobby",
      );
    }
  } finally {
    now.mockRestore();
  }
}

// In each scene seat 1 drops through a tick and comes back renamed; seat 2
// drops and stays away while seat 3 answers.
const step = (kind: Kind, by: number, more: Partial<Step> = {}): Step => ({
  kind,
  by,
  target: 1,
  flag: 1,
  drop: null,
  back: false,
  renamed: false,
  ...more,
});
const dropped = (name: Scene): Voyage => ({
  scene: name,
  steps: [
    step("TICK", 0, { drop: 1 }),
    step("CONFIRM_ROLE", 1, { drop: 1, back: true, renamed: true }),
    step("CONFIRM_CULT_GUNS_STASH_READY", 3, { drop: 2 }),
    step("SUBMIT_CONVERSION_ACTION", 3, { flag: 0 }),
    step("TICK", 0),
  ],
});

const voyageLaw = "presence-voyage";
oracleProperty<Voyage, boolean[]>({
  id: voyageLaw,
  owns: ["party/machine/gameMachine.ts#setOnline"],
  law: {
    statement:
      "For every voyage, a phone dropping and coming back at any step, with any name and photo, leaves the game the same after every step as the voyage without the drop, apart from the Online badge, and no step throws.",
    authority: `party/machine/presence.test.ts, "tracks connections without resetting the action". ${decision}every ready check waits for offline players; a rejoin keeps the seat's profile.`,
    limits:
      "Six seats with Math.random, Date.now and the clock fixed. The drops go to the game machine as GameServer sends them; GameServer itself is driven by the badge law.",
  },
  histories: {
    arbitrary: voyages,
    runs: 100,
    fixedSeeds: [1212],
    bases: 1,
    states: [...scenes],
    constructed: scenes.map((name) => ({
      name,
      enters: [name],
      build: (): Voyage => dropped(name),
    })),
  },
  // A scene counts once a phone drops in it.
  reached: (h) => (h.steps.some((s) => s.drop !== null) ? [h.scene] : []),
  // The plan: which steps drop a phone. The check compares the two runs.
  model: (h) => h.steps.map((s) => s.drop !== null),
  driver: sail,
  check: (_, trace) => {
    const seen = (checkpoint: string) =>
      trace.filter((x) => x.checkpoint === checkpoint).map((x) => x.value);
    return (
      differs("error", voyageLaw, seen("error"), []) ??
      differs("with", voyageLaw, seen("with"), seen("without")) ??
      pass
    );
  },
  calibrations: calibration(voyageLaw, "cultQuiz", "with", "unchanged"),
});

// --- The badge law ----------------------------------------------------------

// partyserver's Server needs Cloudflare's runtime. This stand-in keeps the
// open sockets the way partyserver does, so GameServer's own code runs.
type Phone = { id: string; send: (message: string) => void };
// partyserver files open connections by id, and a closing one leaves by id.
const sockets = vi.hoisted(() => new Map<string, Phone>());
// Where the stand-in router hands an accepted WebSocket request.
const accept = vi.hoisted(() => ({ connect: async (_: Request) => {} }));
vi.mock("partyserver", () => ({
  Server: class {
    name = "TEST";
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
  // As partyserver's router: an address that names no room gets null; a
  // room answers a plain request itself; for a WebSocket the hook may
  // replace the request, then the room accepts it.
  routePartykitRequest: async (
    request: Request,
    _env: unknown,
    options?: {
      onBeforeConnect?: (r: Request, lobby: unknown) => Promise<unknown>;
    },
  ) => {
    const [prefix, party, room] = new URL(request.url).pathname
      .split("/")
      .filter(Boolean);
    if (prefix !== "parties" || !party || !room) return null;
    if (request.headers.get("Upgrade") !== "websocket")
      return new Response(`room ${room}`);
    const replaced = await options?.onBeforeConnect?.(request, {});
    await accept.connect(replaced instanceof Request ? replaced : request);
    return new Response(`socket ${room}`);
  },
}));

const PHONES = 6;
type Wire =
  | { kind: "join"; phone: number; seat: number }
  | { kind: "close"; phone: number }
  | { kind: "reconnect"; phone: number; seat: number; late: boolean }
  | { kind: "host"; phone: number; act: "START_GAME" | "ADD_BOT" }
  | { kind: "restart"; old: boolean };

const phone = fc.integer({ min: 0, max: PHONES - 1 });
const wire: fc.Arbitrary<Wire> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("join" as const),
      phone,
      seat: fc.integer({ min: 0, max: 5 }),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({ kind: fc.constant("close" as const), phone }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("host" as const),
      phone,
      act: fc.constantFrom("START_GAME" as const, "ADD_BOT" as const),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("restart" as const),
      // The game was saved by the release before 2026-12-25.
      old: fc.boolean(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("reconnect" as const),
      phone,
      seat: fc.integer({ min: 0, max: 5 }),
      late: fc.boolean(),
    }),
  },
);

// Before the steps, phones 0 to 4 open and join as p0 (the host) to p4.
const join = (p: number, s: number): Wire => ({
  kind: "join",
  phone: p,
  seat: s,
});
const close = (p: number): Wire => ({ kind: "close", phone: p });
const host = (p: number, act: "START_GAME" | "ADD_BOT"): Wire => ({
  kind: "host",
  phone: p,
  act,
});
const restart: Wire = { kind: "restart", old: false };
const reconnect = (p: number, late: boolean): Wire => ({
  kind: "reconnect",
  phone: p,
  seat: p,
  late,
});
const wires: Record<string, Wire[]> = {
  tabs: [join(5, 1), close(1)],
  dropped: [close(2), join(5, 3)],
  returned: [close(2), join(2, 2)],
  switched: [join(3, 5), join(4, 1)],
  restarted: [restart, join(0, 0), join(5, 1)],
  updated: [{ kind: "restart", old: true }, join(0, 0), join(5, 5)],
  bot: [host(0, "ADD_BOT"), restart, join(1, 1)],
  started: [host(0, "START_GAME"), close(3), join(3, 3), join(4, 5)],
  reconnected: [
    reconnect(1, false),
    host(0, "START_GAME"),
    reconnect(2, false),
  ],
  closedLate: [reconnect(1, true), host(0, "START_GAME"), reconnect(2, true)],
};

// The model: which seat each open phone holds, the roster in order of
// arrival, and whether the voyage has started. A join after the start from a
// seat outside the roster is refused before it binds the phone (GameServer
// answers errors.voyageAlreadyStarted). Only the host's phone starts the
// voyage or adds a bot, and only in the lobby. A restart closes no phone: the
// phones are simply gone. A reconnect is the phone's join from its new
// connection; when the old one closes first, the phone holds nothing in
// between, and when it closes late, it holds nothing the phone still uses.
// After every step each seat's badge is whether an open phone holds it; a
// bot's is always Online.
function badges(steps: Wire[]) {
  const held = new Map<number, string>();
  // The phones with an open connection: a phone opens one with its first
  // message, and keeps it until it closes or the server restarts.
  const open = new Set<number>([0, 1, 2, 3, 4]);
  // For each step, whether each connection that closed in it was quiet:
  // its seat, if any, still held by another open connection.
  const quiet: boolean[][] = [];
  const roster: string[] = [];
  let started = false;
  const reached = new Set<string>();
  const out: Array<Array<[string, boolean]>> = [];
  const holds = (seat: string, except?: number) =>
    [...held].some(([p, s]) => s === seat && p !== except);
  const bind = (p: number, seat: string) => {
    if (started && !roster.includes(seat)) {
      reached.add("started");
      return;
    }
    const before = held.get(p);
    if (before !== undefined && before !== seat) reached.add("switched");
    if (roster.includes(seat) && !holds(seat)) reached.add("returned");
    held.set(p, seat);
    if (!roster.includes(seat)) roster.push(seat);
  };
  for (let p = 0; p < 5; p++) bind(p, id(p));
  reached.clear();
  for (const s of steps) {
    const closes: boolean[] = [];
    if (s.kind === "join" || s.kind === "host") open.add(s.phone);
    if (s.kind === "join") bind(s.phone, id(s.seat));
    if (s.kind === "close") {
      const seat = held.get(s.phone);
      if (seat !== undefined)
        reached.add(holds(seat, s.phone) ? "tabs" : "dropped");
      if (open.delete(s.phone))
        closes.push(seat === undefined || holds(seat, s.phone));
      held.delete(s.phone);
    }
    if (s.kind === "host" && !started && held.get(s.phone) === id(0)) {
      if (s.act === "START_GAME") started = true;
      else roster.push("bot");
    }
    if (s.kind === "restart") {
      reached.add(roster.includes("bot") ? "bot" : "restarted");
      if (s.old) reached.add("updated");
      held.clear();
      open.clear();
    }
    if (s.kind === "reconnect") {
      const seat = held.get(s.phone);
      const was = open.has(s.phone);
      if (seat !== undefined)
        reached.add(s.late ? "closedLate" : "reconnected");
      if (was && !s.late)
        closes.push(seat === undefined || holds(seat, s.phone));
      held.delete(s.phone);
      open.add(s.phone);
      bind(s.phone, id(s.seat));
      if (was && s.late) closes.push(seat === undefined || holds(seat));
    }
    quiet.push(closes);
    out.push(roster.map((seat) => [seat, seat === "bot" || holds(seat)]));
  }
  return { out, reached, quiet };
}

// In-memory durable storage: a value is stored when put is called, and both
// directions copy, as Cloudflare's storage does.
function storage() {
  const data = new Map<string, unknown>();
  return {
    get: async (key: string) => structuredClone(data.get(key)),
    put: async (key: string, value: unknown) => {
      data.set(key, structuredClone(value));
    },
  };
}

/** Makes the saved game one of the release before 2026-12-25. */
async function age({ get, put }: ReturnType<typeof storage>) {
  const saved = (await get("gameSnapshot")) as {
    context: Record<string, unknown>;
  };
  delete saved.context.results;
  delete saved.context.kickedPlayerIds;
  await put("gameSnapshot", saved);
}

async function serve(
  steps: Wire[],
  observe: (checkpoint: string, value: unknown) => void,
) {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  let tick = 1_700_000_000_000;
  const now = vi.spyOn(Date, "now").mockImplementation(() => tick++);
  sockets.clear();
  const ctx = { storage: storage() };
  const boot = async () => {
    const server = new GameServer(ctx as never, {} as never);
    await server.onStart();
    return server;
  };
  let booted = false;
  try {
    let server = await boot();
    // Each phone's open connection. A phone asks for the id c<n> every time,
    // as PartySocket sends the same _pk on each reconnect; partyserver names
    // the connection by _pk, or by a fresh id when the request has none.
    const phones = new Map<number, Phone>();
    let fresh = 0;
    let asking = 0;
    // Every message any open connection is sent, and how many each close
    // in the current step sent.
    let sent = 0;
    let closes: number[] = [];
    accept.connect = async (request) => {
      const socket: Phone = {
        id: new URL(request.url).searchParams.get("_pk") ?? `fresh-${++fresh}`,
        send: () => {
          sent++;
        },
      };
      sockets.set(socket.id, socket);
      phones.set(asking, socket);
      await server.onConnect(socket as never, {} as never);
    };
    const connect = async (p: number) => {
      asking = p;
      await worker.fetch(
        new Request(`https://kraken.test/parties/main/TEST?_pk=c${p}`, {
          headers: { Upgrade: "websocket" },
        }),
        {} as never,
      );
      return phones.get(p) as Phone;
    };
    const open = async (p: number) => phones.get(p) ?? (await connect(p));
    // A connection closes: partyserver forgets the id it was filed under.
    const drop = async (socket: Phone) => {
      sockets.delete(socket.id);
      const before = sent;
      await server.onClose(socket as never);
      closes.push(sent - before);
    };
    const send = async (p: number, message: object) =>
      server.onMessage((await open(p)) as never, JSON.stringify(message));
    const joinAs = (p: number, s: number) =>
      send(p, {
        type: p === 0 && s === 0 && !booted ? "CREATE_LOBBY" : "JOIN_LOBBY",
        playerId: id(s),
        playerName: id(s),
        playerPhoto: null,
        secret: `secret-${s}`,
      });
    // What a phone is shown when it connects: the roster with its badges.
    const look = async () => {
      let roster: unknown = null;
      const eye = {
        id: "eye",
        send: (raw: string) => {
          const data = JSON.parse(raw);
          roster = data.snapshot.context.players.map(
            (p: { id: string; isOnline: boolean }) => [
              p.id.startsWith("bot-") ? "bot" : p.id,
              p.isOnline,
            ],
          );
        },
      };
      await server.onConnect(eye as never, {} as never);
      observe("badges", roster);
    };
    for (let p = 0; p < 5; p++) await joinAs(p, p);
    booted = true;
    for (const s of steps) {
      closes = [];
      if (s.kind === "join") await joinAs(s.phone, s.seat);
      if (s.kind === "host") await send(s.phone, { type: s.act });
      if (s.kind === "close") {
        const socket = phones.get(s.phone);
        if (socket) {
          phones.delete(s.phone);
          await drop(socket);
        }
      }
      if (s.kind === "reconnect") {
        const old = phones.get(s.phone);
        phones.delete(s.phone);
        if (old && !s.late) await drop(old);
        await connect(s.phone);
        await joinAs(s.phone, s.seat);
        if (old && s.late) await drop(old);
      }
      if (s.kind === "restart") {
        sockets.clear();
        phones.clear();
        if (s.old) await age(ctx.storage);
        server = await boot();
      }
      observe("closes", closes);
      await look();
    }
  } catch (error) {
    observe("error", String(error));
  } finally {
    now.mockRestore();
    log.mockRestore();
    sockets.clear();
  }
}

const badgeLaw = "presence-badge";
oracleProperty<Wire[], unknown[]>({
  id: badgeLaw,
  // A closing connection that holds no seat changes nothing, so the server
  // sends the game nothing and broadcasts nothing.
  work: { ratio: 1.53 },
  owns: [
    "party/index.ts#GameServer.onClose",
    "party/index.ts#GameServer.onMessage",
    "party/index.ts#GameServer.leave",
    "party/index.ts#fetch",
    "party/index.ts#freshConnection",
    "party/identity.ts",
    "party/snapshot.ts#markPlayersOffline",
    "party/machine/gameMachine.ts#setOnline",
    "party/machine/gameMachine.ts#createPlayer",
    "party/machine/gameMachine.ts#gameMachine",
  ],
  law: {
    statement:
      "For every sequence of phones joining, closing, reconnecting (the old connection closing before the new one opens, or after it has rejoined) and server restarts, each player's seat shows Online exactly when an open phone holds it, every bot shows Online, and no step throws.",
    authority: `${decision}Online means a phone is connected; bots always show Online. party/identity.ts, release: only the last tab leaving makes a player offline. Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: a reconnecting phone keeps its seat, whichever the server hears first.`,
    limits:
      "Six phones and seats p0 to p5, p0 hosting; every join carries its seat's own secret. Nobody leaves or is kicked, and no ritual starts, so no timer runs on the server's real clock. onStart is driven, not owned: its call to markPlayersOffline is not mutated.",
  },
  histories: {
    arbitrary: fc.array(wire, { maxLength: 12, size: "max" }),
    runs: 50,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(wires),
    constructed: Object.entries(wires).map(([name, steps]) => ({
      name,
      enters: [name],
      build: (): Wire[] => steps,
    })),
  },
  reached: (steps) => badges(steps).reached,
  model: (steps) => badges(steps).out,
  driver: serve,
  check: (_, trace, expected) => {
    const seen = (checkpoint: string) =>
      trace.filter((x) => x.checkpoint === checkpoint).map((x) => x.value);
    return (
      differs("error", badgeLaw, seen("error"), []) ??
      differs("badges", badgeLaw, seen("badges"), expected) ??
      pass
    );
  },
  calibrations: calibration(badgeLaw, "dropped", "badges", [["p0", false]]),
});

// --- The quiet-close law ----------------------------------------------------

const quietLaw = "presence-quiet";
oracleProperty<Wire[], boolean[][]>({
  id: quietLaw,
  owns: [
    "party/index.ts#GameServer.onClose",
    "party/index.ts#GameServer.leave",
    "party/identity.ts#release",
  ],
  law: {
    statement:
      "For every connection that closes while no player's Online badge changes (it held no seat, or another open connection holds its seat), the phones are sent nothing.",
    authority:
      "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: a close that changes no badge sends the phones nothing.",
    limits:
      "The badge law's histories and stand-in. A close that changes a badge may send the phones the new game; this law does not count those messages.",
  },
  histories: {
    arbitrary: fc.array(wire, { maxLength: 12, size: "max" }),
    runs: 50,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(wires),
    constructed: Object.entries(wires).map(([name, steps]) => ({
      name,
      enters: [name],
      build: (): Wire[] => steps,
    })),
  },
  reached: (steps) => [...badges(steps).reached],
  model: (steps) => badges(steps).quiet,
  driver: serve,
  check: (_, trace, quiet) => {
    const seen = (checkpoint: string) =>
      trace.filter((x) => x.checkpoint === checkpoint).map((x) => x.value);
    // Each quiet close sent nothing; a close that changed a badge may send
    // anything, so its expected value is what it sent.
    const sent = seen("closes") as number[][];
    return (
      differs("error", quietLaw, seen("error"), []) ??
      differs(
        "closes",
        quietLaw,
        sent,
        quiet.map((step, i) => step.map((q, j) => (q ? 0 : sent[i]?.[j]))),
      ) ??
      pass
    );
  },
  calibrations: calibration(quietLaw, "tabs", "closes", [1]),
});

// --- The route law ----------------------------------------------------------

const routes = [
  "/parties/main/TEST",
  "/parties/main/abc",
  "/parties/main",
  "/parties",
  "/",
  "/other/main/TEST",
] as const;
type Route = { path: (typeof routes)[number]; socket: boolean };
// The room's own answer, or 404 Not Found when the address names no room.
const routeAnswer = ({ path, socket }: Route) => {
  const [prefix, party, room] = path.split("/").filter(Boolean);
  return prefix === "parties" && party && room
    ? [200, `${socket ? "socket" : "room"} ${room}`]
    : [404, "Not Found"];
};
const routeLaw = "presence-route";
oracleProperty<Route, unknown[]>({
  id: routeLaw,
  owns: ["party/index.ts#fetch"],
  law: {
    statement:
      "For every request, the worker answers with the room's own answer, or 404 Not Found when the address names no room.",
    authority: `Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: approved as stated.`,
    limits:
      "The router is a stand-in for partyserver's: an address names a room when it reads /parties/<party>/<room>, and the room's answer is a marker. Connections are judged by the badge law.",
  },
  histories: {
    arbitrary: fc.record({
      path: fc.constantFrom(...routes),
      socket: fc.boolean(),
    }),
    runs: 30,
    fixedSeeds: [1212],
    bases: 1,
    states: ["room", "noRoom"],
    constructed: [
      {
        name: "room",
        enters: ["room"],
        build: (): Route => ({ path: "/parties/main/TEST", socket: false }),
      },
      {
        name: "noRoom",
        enters: ["noRoom"],
        build: (): Route => ({ path: "/", socket: false }),
      },
    ],
  },
  reached: (r) => [routeAnswer(r)[0] === 200 ? "room" : "noRoom"],
  model: routeAnswer,
  driver: async (r, observe) => {
    accept.connect = async () => {};
    try {
      const response = await worker.fetch(
        new Request(`https://kraken.test${r.path}`, {
          headers: r.socket ? { Upgrade: "websocket" } : {},
        }),
        {} as never,
      );
      observe("answer", [response.status, await response.text()]);
    } catch (error) {
      observe("error", String(error));
    }
  },
  check: (_, trace, expected) => {
    const seen = (checkpoint: string) =>
      trace.filter((x) => x.checkpoint === checkpoint).map((x) => x.value);
    return (
      differs("error", routeLaw, seen("error"), []) ??
      differs("answer", routeLaw, seen("answer"), [expected]) ??
      pass
    );
  },
  calibrations: calibration(routeLaw, "noRoom", "answer", [200, "room /"]),
});
