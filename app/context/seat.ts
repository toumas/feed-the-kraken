import type PartySocket from "partysocket";
import type { MessagePayload, Player } from "../types";

/**
 * Sends a tap to the table, and says whether it went. A phone that is
 * reconnecting ignores the tap; its socket would keep the message and send
 * it once the phone is back.
 */
export function send(socket: PartySocket, message: MessagePayload) {
  const open = socket.readyState === WebSocket.OPEN;
  if (open) socket.send(JSON.stringify(message));
  return open;
}

/** What a phone knows of its seat in the lobby it is in. */
export interface Seat {
  /** The player asked to join on this connection, not the phone by itself. */
  joining?: boolean;
  /** The phone has seen its player at the table. */
  taken?: boolean;
}

/**
 * What a view of the table says of the phone's seat, if anything. A phone that
 * has just connected is sent the table before it has joined, so an empty seat
 * alone says nothing: it is lost once the host has removed the player, or once
 * the player, who had it, has left on another page.
 */
export function readSeat(
  { joining, taken }: Seat,
  table: { players: Player[]; kickedPlayerIds: string[] },
  me: string,
): "seated" | "removed" | "left" | undefined {
  if (table.players.some((p) => p.id === me)) return "seated";
  if (joining) return;
  if (table.kickedPlayerIds.includes(me)) return "removed";
  if (taken) return "left";
}

export type Request = "CREATE_LOBBY" | "JOIN_LOBBY" | "UPDATE_PROFILE";
/** They asked for a seat, and not only for another name or photo on theirs. */
const isForSeat = (asked: Request | null) =>
  asked !== null && asked !== "UPDATE_PROFILE";
/** A lobby the player went to, and which time that was. */
export interface Visit {
  code: string;
  id: string;
}
// The browser keeps the player's latest visit, for a page that is opened
// later. Its tabs share that, and a tab may learn late what became of its own
// visit, so each touches only what is about its own.
const CODE = "kraken_lobby_code";
const VISIT = "kraken_visit";
export const latestVisit = (): Visit | null => {
  const code = localStorage.getItem(CODE);
  return code ? { code, id: localStorage.getItem(VISIT) ?? "" } : null;
};
// What the player asked for on saving their profile and has yet to get. It is
// kept too, so that it outlives a lost message and a reload. Only their last
// word counts: a tab that slept through a later visit has nothing to ask.
const REQUEST = "kraken_request";
const isLatest = ({ id }: Visit) => localStorage.getItem(VISIT) === id;
export const request = (visit: Visit) =>
  isLatest(visit) ? (localStorage.getItem(REQUEST) as Request | null) : null;
const fulfil = (visit: Visit) => {
  if (isLatest(visit)) localStorage.removeItem(REQUEST);
};

export function startVisit(code: string, asked: Request): Visit {
  const visit = { code, id: crypto.randomUUID() };
  localStorage.setItem(CODE, code);
  localStorage.setItem(VISIT, visit.id);
  localStorage.setItem(REQUEST, asked);
  return visit;
}

/**
 * The player saved another name or photo in the lobby. The phone asks for it
 * again on every connection until the table shows it, as the message may be
 * lost. That is their last word, unless they went to another lobby since.
 */
export const saveProfile = (visit: Visit) =>
  latestVisit()?.code === visit.code
    ? startVisit(visit.code, "UPDATE_PROFILE")
    : visit;

/**
 * The visit is over. A player who leaves gives up their seat, so a later visit
 * to that lobby is over with it. A tab that hears of it from the table may be
 * behind the times: the player can have joined again since.
 */
export function endVisit(visit: Visit, byPlayer: boolean) {
  fulfil(visit);
  const latest = latestVisit();
  if (byPlayer ? latest?.code === visit.code : latest?.id === visit.id)
    localStorage.removeItem(CODE);
}

interface Me {
  playerId: string;
  playerName: string;
  playerPhoto: string | null;
}

/**
 * Asks for the player's seat on a socket that has just opened. An earlier
 * create may have arrived with only its answer lost: the lobby is there then,
 * ignores a second one, and is joined. A seat the player had keeps its name
 * and photo when they join, so the ones they saved follow. A phone that comes
 * back by itself wants the seat it had, not a new one: the player may have left
 * in another tab.
 */
export function ask(
  socket: PartySocket,
  me: Me,
  proof: { secret: string; returning: boolean },
  visit: Visit,
) {
  const asked = request(visit);
  const say = (message: object) => socket.send(JSON.stringify(message));
  if (asked === "CREATE_LOBBY") say({ type: asked, ...me, ...proof });
  say({ type: "JOIN_LOBBY", ...me, ...proof, seatedOnly: !isForSeat(asked) });
  if (asked)
    say({
      type: "UPDATE_PROFILE",
      name: me.playerName,
      photoUrl: me.playerPhoto,
    });
}

/**
 * The table shows the player's seat. They have what they asked for once their
 * name and photo are on it; a voyage changes neither.
 */
export function settle(seat: Player, me: Me, isPlaying: boolean, visit: Visit) {
  const isMine =
    seat.name === me.playerName && seat.photoUrl === me.playerPhoto;
  if (isPlaying || isMine) fulfil(visit);
}

/**
 * Takes back a request whose answer the player did not wait for: it may be on
 * its way already, or have arrived with its answer lost. Says whether there was
 * one: a seat that the phone came back to by itself stays, also with a new name.
 */
export function takeBack(socket: PartySocket, visit: Visit) {
  const asked = isForSeat(request(visit));
  if (asked) send(socket, { type: "LEAVE_LOBBY" });
  return asked;
}
