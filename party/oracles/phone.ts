import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { type ComponentType, createElement, useState } from "react";
import { renderToString } from "react-dom/server";
import { vi } from "vitest";
import GamePage from "../../app/[lng]/game/page";
import IdentifyPage from "../../app/[lng]/identify/page";
import LobbyPage from "../../app/[lng]/lobby/page";
import HomePage from "../../app/[lng]/page";
import { GameProvider, useGame } from "../../app/context/GameContext";
import type { GameContext } from "../machine/types";
import { seeded } from "./parts";

// One player's phone as they hold it: the app's own pages in a browser, on an
// in-memory network to the real GameServer. Only the network, the router and
// the other players are stand-ins. No oracle's model reads this file.

export const ME = "me";
export const MY_NAME = "Mia";
/** The other players of every room: p0 hosts it. */
export const OTHERS = ["p0", "p1", "p2", "p3", "p4"];
const LAG = 5;

export type Game = ReturnType<typeof useGame>;
export type Message = { type: string } & Record<string, unknown>;
type Wire = { id: string; send(text: string): void };
interface Room {
  name: string;
  wires: Map<string, Wire>;
  gameActor: {
    getSnapshot(): { value: unknown; context: GameContext };
    subscribe(look: () => void): void;
  };
  onStart(): Promise<void>;
  onConnect(wire: Wire, request: object): Promise<void>;
  onMessage(wire: Wire, text: string): Promise<void>;
  onClose(wire: Wire): Promise<void>;
}

vi.mock("partyserver", () => ({
  Server: class {
    name = "";
    wires = new Map<string, Wire>();
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
    getConnections() {
      return this.wires.values();
    }
    broadcast(text: string) {
      for (const wire of this.wires.values()) wire.send(text);
    }
  },
  routePartykitRequest: async () => null,
}));

// The router changes the address and draws that page.
const router = vi.hoisted(() => ({
  show: (_: string): void => {},
  go: {} as Record<"push" | "replace" | "prefetch" | "back", unknown>,
}));
vi.mock("next/navigation", () => {
  const go = (how: "pushState" | "replaceState") => (path: string) => {
    window.history[how]({}, "", path);
    router.show(path);
  };
  router.go = {
    push: go("pushState"),
    replace: go("replaceState"),
    prefetch() {},
    back() {},
  };
  return {
    useRouter: () => router.go,
    useParams: () => ({ lng: location.pathname.split("/")[1] || "en" }),
    usePathname: () => location.pathname,
    useSearchParams: () => new URLSearchParams(location.search),
  };
});

// The server's types come from Cloudflare, which this project's page types
// do not know, so it is loaded by name and typed by what a phone needs.
const { GameServer } = await vi.importActual<{
  GameServer: new (ctx: object, env: object) => Room;
}>("../index");

// jsdom loads no page, so what the app asks for is loaded here, as a browser
// would: the page may first ask "Leave site?", and this player then stays.
let leaving: string | null = null;
let objected = false;
const [impl] = Object.getOwnPropertySymbols(window.location);
const navigation = (window.location as unknown as Record<symbol, object>)[impl];
Object.assign(navigation, {
  _locationObjectNavigate(url: { path: string[] }) {
    const question = new Event("beforeunload", { cancelable: true });
    if (window.dispatchEvent(question)) leaving = `/${url.path.join("/")}`;
    else objected = true;
  },
});

// Whether the page came over HTTPS, as the real one does.
let secure = false;
Object.defineProperty(navigation, "protocol", {
  configurable: true,
  get: () => (secure ? "https:" : "http:"),
});
export const goSecure = () => {
  secure = true;
};

/** Whether "Leave site?" has come up since the last call. */
export function asked() {
  const was = objected;
  objected = false;
  return was;
}

// --- Network ----------------------------------------------------------------

const rooms = new Map<string, Room>();
const sockets = new Set<Socket>();
let up = true;
/** The network goes as my phone next asks to join, and takes the join along. */
let failing = false;
/** What my phone sends on its next connection takes this long to arrive. */
let slow = LAG;
/** The network drops the next message of my phone and stays up. */
let dropping = false;
let wires = 0;
/** While the page is frozen, what arrives waits here. */
let frozen: (() => void)[] | null = null;
/** Every message of my phone that reached a server. */
const received: Message[] = [];

function room(code: string): Room {
  const known = rooms.get(code);
  if (known) return known;
  const made = new GameServer(
    { storage: { get: async () => undefined, put: async () => {} } },
    {},
  );
  made.name = code;
  rooms.set(code, made);
  // It is ready within the same tick, before any message crosses the network.
  void made.onStart();
  return made;
}

class Socket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = "blob";
  private server?: Room;
  /** What is still on its way to the server never gets there. */
  lost = false;
  private wire: Wire;
  private readonly lag = slow;

  constructor(url: string) {
    super();
    slow = LAG;
    // A secure page may open no other socket, and a server without TLS, as
    // in development, answers no secure one.
    const blocked = url.startsWith("wss:") !== secure;
    sockets.add(this);
    this.wire = {
      id: `mine-${++wires}`,
      send: (data) => {
        setTimeout(() => {
          const arrive = () => {
            if (this.readyState === Socket.OPEN)
              this.dispatchEvent(new MessageEvent("message", { data }));
          };
          if (frozen) frozen.push(arrive);
          else arrive();
        }, LAG);
      },
    };
    setTimeout(() => {
      if (this.readyState !== Socket.CONNECTING) return;
      if (!up || blocked) {
        this.readyState = Socket.CLOSED;
        sockets.delete(this);
        this.dispatchEvent(new Event("error"));
        return;
      }
      const code = new URL(url).pathname.split("/").pop() as string;
      this.server = room(decodeURIComponent(code));
      this.server.wires.set(this.wire.id, this.wire);
      void this.server.onConnect(this.wire, {});
      this.readyState = Socket.OPEN;
      this.dispatchEvent(new Event("open"));
    }, 2 * LAG);
  }

  // A browser says when a listener throws; jsdom keeps it to itself.
  private heard = new Map<unknown, (event: Event) => void>();
  addEventListener(type: string, listener: (event: Event) => void) {
    const loud = (event: Event) => {
      try {
        listener(event);
      } catch (error) {
        console.error(error);
      }
    };
    this.heard.set(listener, loud);
    super.addEventListener(type, loud);
  }
  removeEventListener(type: string, listener: (event: Event) => void) {
    super.removeEventListener(type, this.heard.get(listener) ?? listener);
  }

  send(text: string) {
    if (failing && JSON.parse(text).type === "JOIN_LOBBY") {
      failing = up = false;
      setTimeout(() => this.close(1006));
      return;
    }
    if (dropping) {
      dropping = false;
      return;
    }
    const { server, wire } = this;
    setTimeout(() => {
      if (this.lost || !server?.wires.has(wire.id)) return;
      received.push(JSON.parse(text));
      void server.onMessage(wire, text);
    }, this.lag);
  }

  close(code = 1000) {
    if (this.readyState >= Socket.CLOSING) return;
    this.readyState = Socket.CLOSED;
    sockets.delete(this);
    const { server, wire } = this;
    if (server)
      setTimeout(() => {
        server.wires.delete(wire.id);
        void server.onClose(wire);
      }, this.lag + 1);
    this.dispatchEvent(new CloseEvent("close", { code }));
  }
}

// --- Phone ------------------------------------------------------------------

const PAGES: Record<string, ComponentType> = {
  "/en/": HomePage,
  "/en/identify": IdentifyPage,
  "/en/lobby": LobbyPage,
  "/en/game": GamePage,
};

let game: Game;
function Page() {
  game = useGame();
  const [path, show] = useState(location.pathname);
  router.show = (next) => show(new URL(next, location.href).pathname);
  return createElement(PAGES[path.replace(/^\/fi/, "/en")]);
}

/**
 * Lets time pass, and loads the page the app has gone to. The page redraws
 * between any two events, as a browser's does.
 */
export async function pass(ms: number) {
  let passing = true;
  setTimeout(() => {
    passing = false;
  }, ms);
  while (passing)
    await act(async () => {
      await vi.advanceTimersToNextTimerAsync();
    });
  if (leaving) await load(leaving);
}

/** Closes the page, and its sockets with it. */
export async function shut() {
  cleanup();
  for (const socket of sockets) socket.close(1006);
  frozen = null;
  leaving = null;
  await pass(50);
}

/** Loads a page: a link, a scanned code, a reload or a reopened app. */
export async function load(path: string) {
  await shut();
  window.history.pushState({}, "", path);
  // The server draws the page first, knowing nothing of this phone, and the
  // phone takes over what it drew.
  const page = createElement(GameProvider, null, createElement(Page));
  const container = document.createElement("div");
  const browser = window;
  vi.stubGlobal("window", undefined);
  try {
    container.innerHTML = renderToString(page);
  } finally {
    vi.stubGlobal("window", browser);
  }
  document.body.append(container);
  await act(async () => {
    render(page, {
      container,
      hydrate: true,
      onRecoverableError: (error) => console.error(String(error)),
    });
  });
  await pass(200);
}

/**
 * Scans a lobby's QR code and saves the profile it asks for. The network may
 * lose the join.
 */
export async function scan(code: string, lost = false) {
  await load(`/en/identify?next=join&code=${code}`);
  failing = lost;
  await press("Save Profile");
  await pass(200);
}

/** The phone loses its network, or falls asleep and its socket with it. */
export async function drop() {
  up = false;
  await act(async () => {
    for (const socket of sockets) socket.close(1006);
  });
  await pass(50);
}

/**
 * The network is gone, and my phone has yet to notice: its sockets stay open,
 * and whatever it sends or has just sent is lost.
 */
export function mute() {
  up = false;
  for (const socket of sockets) socket.lost = true;
}

/**
 * What the phone has just sent is lost, and then the network. The table's own
 * last words still arrive.
 */
export async function cut() {
  mute();
  await pass(LAG);
  await drop();
}

/** The network is back, and the phone has just got through to the server. */
export async function reach() {
  up = true;
  while (![...sockets].some((s) => s.readyState === 1)) await pass(3);
}

/** The network is back, and the phone has yet to notice. */
export const heal = () => {
  up = true;
};

/** The network is back, and the phone has had time to reconnect. */
export async function back() {
  up = true;
  await pass(12_000);
}

/** The next thing my phone sends is lost on the way, or is not after all. */
export const loseNext = () => {
  dropping = true;
};
export const keepNext = () => {
  dropping = false;
};

/** What my phone sends on its next connection arrives late, in order. */
export const slowNext = () => {
  slow = 200;
};

/** The page stops running but keeps its socket. */
export const freeze = () => {
  frozen = [];
};

/** The page runs again and gets everything sent meanwhile at once. */
export async function thaw() {
  const late = frozen ?? [];
  frozen = null;
  await act(async () => {
    for (const arrive of late) arrive();
  });
  await pass(50);
}

/** Goes to a page inside the app, as the browser's Back does. */
export async function goTo(path: string) {
  await act(async () => {
    window.history.pushState({}, "", path);
    router.show(path);
  });
  await pass(50);
}

/** What useGame() offers the page now. */
export const mine = () => game;

export async function use(tap: (game: Game) => void) {
  await act(async () => tap(game));
  await pass(50);
}

const isShown = (element: Element) => {
  for (let e: Element | null = element; e; e = e.parentElement)
    if ((e as HTMLElement).style?.display === "none") return false;
  return true;
};
export const shown = (selector: string) =>
  [...document.querySelectorAll(selector)].filter(isShown);
/** Each piece of text on the screen, as the player reads it. */
export const texts = () =>
  shown("*")
    .filter((e) => [...e.childNodes].some((n) => n.nodeType === 3))
    .map((e) => (e.textContent ?? "").trim());

/**
 * Presses a button on the screen: the last one drawn is on top. With a text,
 * the button nearest to it, as the one that closes the window it titles. With
 * no wait, the next tap comes before the table can answer.
 */
export async function press(name: string | RegExp, beside?: string, wait = 50) {
  let around: Element | null | undefined =
    beside === undefined
      ? document.body
      : shown("*").find((e) => !e.children.length && e.textContent === beside);
  const named = (b: Element) => {
    const text = b.textContent?.trim() || b.getAttribute("title") || "";
    return typeof name === "string" ? text === name : name.test(text);
  };
  while (around && ![...around.querySelectorAll("button")].some(named))
    around = around.parentElement;
  const button = shown("button")
    .filter((b) => named(b) && around?.contains(b))
    .pop();
  if (!button) throw new Error(`No button ${name} on ${location.pathname}`);
  await tap(button, wait);
}

/** Everything drawn while this runs, also what is gone again at once. */
export async function drawn(run: () => Promise<unknown>) {
  const seen: string[] = [];
  const read = (records: MutationRecord[]) => {
    for (const { addedNodes } of records)
      for (const node of addedNodes) seen.push(node.textContent ?? "");
  };
  const observer = new MutationObserver(read);
  observer.observe(document.body, { childList: true, subtree: true });
  await run();
  read(observer.takeRecords());
  observer.disconnect();
  return seen.join("\n");
}

/** Taps something on the screen. */
export async function tap(element: Element, wait = 50) {
  await act(async () => {
    fireEvent.click(element);
  });
  if (wait) await pass(wait);
}

/** Picks a player in a list of players. */
export async function pick(id: string, wait = 50) {
  const [radio] = shown(`input[type=radio][value="${id}"]`);
  if (!radio) throw new Error(`No player ${id} to pick`);
  await tap(radio, wait);
}

/** Types into a field on the screen. */
export async function type(selector: string, value: string, wait = 50) {
  const [field] = shown(selector);
  if (!field) throw new Error(`No field ${selector} on ${location.pathname}`);
  await act(async () => {
    fireEvent.change(field, { target: { value } });
  });
  if (wait) await pass(wait);
}

/** Everything the phone shows and keeps, by where it is. */
export const everything = (): Record<string, string> => ({
  page: window.location.pathname,
  screen: document.body.innerHTML,
  storage: JSON.stringify(Object.entries(localStorage).sort()),
  state: JSON.stringify(game),
});

/** The messages of my phone that reached a server since the last call. */
export const arrived = () => received.splice(0).map((m) => m.type);

// --- Table ------------------------------------------------------------------

let hurry = false;
/** Lets the table do all this within the same millisecond. */
export async function atOnce(run: () => Promise<void>) {
  hurry = true;
  await run();
  hurry = false;
  await pass(4 * LAG);
}

/** What another player's phone sends. */
export async function tell(code: string, id: string, message: Message) {
  const server = room(code);
  const wire = { id: `${code}-${id}`, send() {} };
  if (!server.wires.has(wire.id)) server.wires.set(wire.id, wire);
  await act(async () => {
    await server.onMessage(wire, JSON.stringify(message));
  });
  if (!hurry) await pass(4 * LAG);
}

/** Another player's phone goes offline. */
export async function lose(code: string, id: string) {
  const server = room(code);
  const wire = server.wires.get(`${code}-${id}`) as Wire;
  server.wires.delete(wire.id);
  await act(async () => server.onClose(wire));
  await pass(4 * LAG);
}

export const enter = (type: string, id: string, name: string) => ({
  type,
  playerId: id,
  playerName: name,
  playerPhoto: "data:photo",
  secret: `secret-${id}`,
});

const CARD: Record<string, string> = {
  SAILOR: "Sailor",
  CULT_LEADER: "Cult Leader",
};
/** Starts a voyage dealt by hand: my role, and p0 to p4's in order. */
export async function sail(code: string, mine: string, others: string[]) {
  await tell(code, "p0", {
    type: "SET_ROLE_DISTRIBUTION_MODE",
    mode: "manual",
  });
  await tell(code, "p0", { type: "START_GAME" });
  for (const [i, role] of others.entries()) {
    await tell(code, OTHERS[i], { type: "SELECT_ROLE", role });
    await tell(code, OTHERS[i], { type: "CONFIRM_ROLE" });
  }
  await press(new RegExp(`^${CARD[mine]}`));
  await press("Confirm");
  await press("To the Voyage!");
}

/** The state of a room, as its server holds it. */
export const at = (code: string) => room(code).gameActor.getSnapshot();
export const seated = (code: string) =>
  at(code).context.players.some((p) => p.id === ME);

/** How many connections my phone holds open. */
export const connections = () =>
  [...sockets].filter((s) => s.readyState === Socket.OPEN).length;

/** Counts how often my player gets a seat in a room from now on. */
export function comings(code: string) {
  let was = seated(code);
  let count = 0;
  room(code).gameActor.subscribe(() => {
    const is = seated(code);
    if (is && !was) count++;
    was = is;
  });
  return () => count;
}

/**
 * Sets up the phone and rooms of five players each, runs one history, and
 * clears everything away. An error of the app or the driver is an
 * observation.
 */
export async function withPhone(
  codes: string[],
  observe: (checkpoint: string, value: unknown) => void,
  run: () => Promise<void>,
) {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  vi.stubGlobal("WebSocket", Socket);
  vi.spyOn(Math, "random").mockImplementation(seeded(7));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation((...what) => {
    if (what[0] !== "Socket error:") observe("error", what.map(String));
  });
  rooms.clear();
  sockets.clear();
  received.length = 0;
  up = true;
  failing = dropping = secure = false;
  slow = LAG;
  frozen = null;
  leaving = null;
  objected = false;
  localStorage.clear();
  localStorage.setItem("kraken_player_id", ME);
  localStorage.setItem("kraken_player_secret", `secret-${ME}`);
  localStorage.setItem("kraken_player_name", MY_NAME);
  localStorage.setItem("kraken_player_photo", "data:photo");
  try {
    for (const code of codes) {
      room(code);
      await pass(LAG);
      for (const [i, id] of OTHERS.entries())
        await tell(
          code,
          id,
          enter(i ? "JOIN_LOBBY" : "CREATE_LOBBY", id, `Player ${id}`),
        );
    }
    await run();
  } catch (error) {
    observe("error", String(error));
  } finally {
    await shut();
    localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
}
