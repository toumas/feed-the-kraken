import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  type ComponentType,
  type Context,
  createElement,
  useContext,
  useState,
} from "react";
import { renderToString } from "react-dom/server";
import { vi } from "vitest";
import GamePage from "../../app/[lng]/game/page";
import IdentifyPage from "../../app/[lng]/identify/page";
import JoinPage from "../../app/[lng]/join/page";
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

/**
 * One browser tab: the app with a page, a router and sockets of its own. The
 * tabs share the browser's storage and nothing else.
 */
interface Tab {
  /** Its address, while it is in the background. */
  path: string;
  show(path: string): void;
  go: Record<"push" | "replace" | "prefetch" | "back", unknown>;
  game?: Game;
  container?: HTMLElement;
  unmount(): void;
  /** What it does before it is closed or goes elsewhere. */
  guards: Set<EventListener>;
  /** While it sleeps, what happens to it waits here. */
  held: (() => void)[] | null;
  /** The pages it has shown. Closing one ends its timers and sockets. */
  pages: number;
}
// Each app knows its tab by this context.
const shared = vi.hoisted(() => ({
  tab: null as unknown as Context<unknown>,
  path: (_: unknown): URL => new URL(location.href),
}));
vi.mock("next/navigation", async () => {
  const { createContext, useContext } = await import("react");
  shared.tab = createContext<unknown>(null);
  const useUrl = () => shared.path(useContext(shared.tab));
  return {
    useRouter: () => (useContext(shared.tab) as Tab).go,
    useParams: () => ({ lng: useUrl().pathname.split("/")[1] || "en" }),
    usePathname: () => useUrl().pathname,
    useSearchParams: () => new URLSearchParams(useUrl().search),
  };
});

function newTab(path: string): Tab {
  // The router changes the address and draws that page.
  const go = (how: "pushState" | "replaceState") => (to: string) => {
    if (tab === front) window.history[how]({}, "", to);
    else tab.path = to;
    tab.show(to);
  };
  const tab: Tab = {
    path,
    show() {},
    go: {
      push: go("pushState"),
      replace: go("replaceState"),
      prefetch() {},
      back() {},
    },
    unmount() {},
    guards: new Set(),
    held: null,
    pages: 0,
  };
  return tab;
}
/** The tab on the screen, and all that are open. */
let front = newTab("/");
let tabs = [front];
shared.path = (tab) =>
  new URL(
    tab === front || !tab ? location.href : (tab as Tab).path,
    location.href,
  );

// Whose code runs now: a tab's or the server's. Timers go on as whoever set
// them, since both sides live in one process here.
const SERVER = "server";
let running: Tab | typeof SERVER | null = null;
const current = () => (running === null ? front : running);
function as<T>(who: Tab | typeof SERVER, run: () => T): T {
  const was = running;
  const here = location.href;
  const isBehind = who !== SERVER && who !== front;
  running = who;
  if (isBehind) window.history.replaceState({}, "", who.path);
  try {
    return run();
  } finally {
    running = was;
    if (isBehind) {
      who.path = location.pathname + location.search;
      window.history.replaceState({}, "", here);
    }
  }
}
/** Something happens to a tab, or will once it wakes. */
function happen(tab: Tab, run: () => void) {
  if (tab.held) tab.held.push(run);
  else as(tab, run);
}
/** The timers of the test itself, which no tab's sleep holds up. */
let later = setTimeout;

/** How far the phone's own clock is ahead of the server's. */
let ahead = 0;
/** How long the phone slept: its stopwatch stood still meanwhile. */
let napped = 0;
export const setClock = (ms: number) => {
  ahead = ms;
};
function setUpTime() {
  const real = {
    setTimeout,
    now: Date.now,
    stopwatch: performance.now.bind(performance),
  };
  later = real.setTimeout;
  ahead = napped = 0;
  const wrapped = ((
    run: (...a: unknown[]) => void,
    ms?: number,
    ...a: unknown[]
  ) => {
    const who = current();
    if (who === SERVER)
      return real.setTimeout(() => as(who, () => run(...a)), ms);
    const page = who.pages;
    return real.setTimeout(() => {
      if (who.pages === page) happen(who, () => run(...a));
    }, ms);
  }) as typeof setTimeout;
  // The marks by which the fake clock knows what to put back.
  globalThis.setTimeout = Object.assign(wrapped, real.setTimeout);
  vi.spyOn(Date, "now").mockImplementation(
    () => real.now() + (current() === SERVER ? 0 : ahead),
  );
  vi.spyOn(performance, "now").mockImplementation(
    () => real.stopwatch() - napped,
  );
  // A run that was cut off ends late, when the clock is no longer its own.
  return () => {
    if (globalThis.setTimeout === wrapped)
      globalThis.setTimeout = real.setTimeout;
  };
}
/** The time by the server's clock. */
export const time = () => as(SERVER, () => Date.now());

// "Leave site?" is asked by the tab on the screen alone.
const listen = window.addEventListener.bind(window);
const unlisten = window.removeEventListener.bind(window);
type Listen = typeof window.addEventListener;
window.addEventListener = ((type: string, f: EventListener, o?: boolean) => {
  const who = current();
  if (type === "beforeunload" && who !== SERVER) who.guards.add(f);
  listen(type, f, o);
}) as Listen;
window.removeEventListener = ((type: string, f: EventListener, o?: boolean) => {
  for (const tab of tabs) if (type === "beforeunload") tab.guards.delete(f);
  unlisten(type, f, o);
}) as Listen;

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
  _locationObjectNavigate(url: { path: string[]; query: string | null }) {
    const who = current();
    const to = `/${url.path.join("/")}${url.query ? `?${url.query}` : ""}`;
    // Nobody looks at a tab in the background, so it asks nothing.
    if (who !== SERVER && who !== front) {
      who.path = to;
      who.show(who.path);
      return;
    }
    const question = new Event("beforeunload", { cancelable: true });
    if (window.dispatchEvent(question)) leaving = to;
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
// A connection reconnects after a promise, when it is lost whose code runs. It
// keeps its id, so it stays with the tab that first opened it.
const owners = new Map<string, Tab>();
/** The lobbies that the phone has called, in order. */
export const calls: string[] = [];
const roomOf = (url: string) =>
  decodeURIComponent(new URL(url).pathname.split("/").pop() as string);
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
  void as(SERVER, () => made.onStart());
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
  readonly tab: Tab;

  constructor(url: string) {
    super();
    const id = new URL(url).searchParams.get("_pk") as string;
    const who = current();
    this.tab = owners.get(id) ?? (who === SERVER ? front : who);
    owners.set(id, this.tab);
    calls.push(roomOf(url));
    slow = LAG;
    // A secure page may open no other socket, and a server without TLS, as
    // in development, answers no secure one.
    const blocked = url.startsWith("wss:") !== secure;
    sockets.add(this);
    this.wire = {
      id: `mine-${++wires}`,
      send: (data) => {
        later(() => {
          const arrive = () =>
            happen(this.tab, () => {
              if (this.readyState === Socket.OPEN)
                this.dispatchEvent(new MessageEvent("message", { data }));
            });
          if (frozen && this.tab === front) frozen.push(arrive);
          else arrive();
        }, LAG);
      },
    };
    later(() => {
      if (this.readyState !== Socket.CONNECTING) return;
      if (!up || blocked) {
        this.readyState = Socket.CLOSED;
        sockets.delete(this);
        happen(this.tab, () => this.dispatchEvent(new Event("error")));
        return;
      }
      this.server = room(roomOf(url));
      this.server.wires.set(this.wire.id, this.wire);
      const { server, wire } = this;
      void as(SERVER, () => server.onConnect(wire, {}));
      this.readyState = Socket.OPEN;
      happen(this.tab, () => this.dispatchEvent(new Event("open")));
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
      later(() => this.close(1006));
      return;
    }
    if (dropping) {
      dropping = false;
      return;
    }
    const { server, wire } = this;
    later(() => {
      if (this.lost || !server?.wires.has(wire.id)) return;
      received.push(JSON.parse(text));
      void as(SERVER, () => server.onMessage(wire, text));
    }, this.lag);
  }

  close(code = 1000) {
    if (this.readyState >= Socket.CLOSING) return;
    this.readyState = Socket.CLOSED;
    sockets.delete(this);
    const { server, wire } = this;
    if (server)
      later(() => {
        server.wires.delete(wire.id);
        void as(SERVER, () => server.onClose(wire));
      }, this.lag + 1);
    happen(this.tab, () =>
      this.dispatchEvent(new CloseEvent("close", { code })),
    );
  }
}

// --- Phone ------------------------------------------------------------------

const PAGES: Record<string, ComponentType> = {
  "/en/": HomePage,
  "/en/identify": IdentifyPage,
  "/en/join": JoinPage,
  "/en/lobby": LobbyPage,
  "/en/game": GamePage,
};

function Page() {
  const tab = useContext(shared.tab) as Tab;
  tab.game = useGame();
  const [path, show] = useState(shared.path(tab).pathname);
  tab.show = (next) => show(new URL(next, location.href).pathname);
  return createElement(PAGES[path.replace(/^\/fi/, "/en")]);
}

/**
 * Lets time pass, and loads the page the app has gone to. The page redraws
 * between any two events, as a browser's does.
 */
export async function pass(ms: number) {
  let passing = true;
  later(() => {
    passing = false;
  }, ms);
  while (passing)
    await act(async () => {
      await vi.advanceTimersToNextTimerAsync();
    });
  if (leaving) await load(leaving);
}

/** Closes the page on the screen, and its sockets with it. */
export async function shut() {
  front.unmount();
  front.unmount = () => {};
  front.container?.remove();
  for (const socket of sockets) if (socket.tab === front) socket.close(1006);
  front.pages++;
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
  const page = createElement(
    shared.tab.Provider,
    { value: front },
    createElement(GameProvider, null, createElement(Page)),
  );
  const container = document.createElement("div");
  const browser = window;
  vi.stubGlobal("window", undefined);
  try {
    container.innerHTML = renderToString(page);
  } finally {
    vi.stubGlobal("window", browser);
  }
  document.body.append(container);
  front.container = container;
  await act(async () => {
    front.unmount = render(page, {
      container,
      hydrate: true,
      onRecoverableError: (error) => console.error(String(error)),
    }).unmount;
  });
  await pass(200);
}

/** Brings a tab to the screen; the one there goes to the background. */
export function look(tab: Tab) {
  if (tab === front) return;
  front.path = location.pathname + location.search;
  front.container?.remove();
  for (const guard of front.guards) unlisten("beforeunload", guard);
  front = tab;
  window.history.replaceState({}, "", tab.path);
  if (tab.container) document.body.append(tab.container);
  for (const guard of tab.guards) listen("beforeunload", guard);
}

/** Opens an empty tab, as a scanned code does. */
export function open() {
  const tab = newTab("/en/");
  tabs.push(tab);
  look(tab);
  return tab;
}

/**
 * The browser puts a tab in the background to sleep. It notices nothing until
 * it wakes. Its connection goes too, or stays and gathers messages.
 */
export async function sleep(tab: Tab, keepsConnection: boolean) {
  tab.held = [];
  if (!keepsConnection)
    for (const socket of sockets) if (socket.tab === tab) socket.close(1006);
  await pass(50);
}
export async function wake(tab: Tab) {
  const { held } = tab;
  tab.held = null;
  await act(async () => {
    for (const run of held ?? []) as(tab, run);
  });
  await pass(50);
}

/** The phone sleeps: its connection goes, and its stopwatch stands still. */
export async function nap(ms: number) {
  await sleep(front, false);
  await pass(ms);
  napped += ms;
  await wake(front);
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
    front.show(path);
  });
  await pass(50);
}

/** What useGame() offers the page now. */
export const mine = () => front.game as Game;

export async function use(tap: (game: Game) => void) {
  await act(async () => tap(mine()));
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

/** Types into a field on the screen, which cuts off what is too long for it. */
export async function type(selector: string, value: string, wait = 50) {
  const [field] = shown(selector) as HTMLInputElement[];
  if (!field) throw new Error(`No field ${selector} on ${location.pathname}`);
  const kept = field.maxLength < 0 ? value : value.slice(0, field.maxLength);
  await act(async () => {
    fireEvent.change(field, { target: { value: kept } });
  });
  if (wait) await pass(wait);
}

/** Everything the phone shows and keeps, by where it is. */
export const everything = (): Record<string, string> => ({
  page: window.location.pathname,
  screen: document.body.innerHTML,
  storage: JSON.stringify(Object.entries(localStorage).sort()),
  state: JSON.stringify(front.game),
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
export async function tell(
  code: string,
  id: string,
  message: Message,
  wait = 4 * LAG,
) {
  const server = room(code);
  const wire = { id: `${code}-${id}`, send() {} };
  if (!server.wires.has(wire.id)) server.wires.set(wire.id, wire);
  await act(async () => {
    await as(SERVER, () => server.onMessage(wire, JSON.stringify(message)));
  });
  if (wait && !hurry) await pass(wait);
}

/** Another player's phone goes offline. */
export async function lose(code: string, id: string) {
  const server = room(code);
  const wire = server.wires.get(`${code}-${id}`) as Wire;
  server.wires.delete(wire.id);
  await act(async () => as(SERVER, () => server.onClose(wire)));
  await pass(4 * LAG);
}

export const enter = (type: string, id: string, name: string) => ({
  type,
  playerId: id,
  playerName: name,
  playerPhoto: "data:image/photo",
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
  const restoreTime = setUpTime();
  vi.stubGlobal("WebSocket", Socket);
  // A tap that throws leaves the page standing; the browser only reports it.
  const report = ({ message }: ErrorEvent) => observe("error", message);
  window.addEventListener("error", report);
  front = newTab("/");
  tabs = [front];
  vi.spyOn(Math, "random").mockImplementation(seeded(7));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation((...what) => {
    if (what[0] !== "Socket error:") observe("error", what.map(String));
  });
  rooms.clear();
  sockets.clear();
  received.length = calls.length = 0;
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
  localStorage.setItem("kraken_player_photo", "data:image/photo");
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
    for (const tab of tabs) {
      tab.held = null;
      look(tab);
      await shut();
    }
    cleanup();
    window.removeEventListener("error", report);
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    restoreTime();
    vi.useRealTimers();
  }
}
