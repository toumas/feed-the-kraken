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

// What the player asked for on the profile page and has yet to get. It is kept
// with the lobby's code, so that it outlives a lost message and a reload.
const REQUEST = "kraken_request";
export type Request = "CREATE_LOBBY" | "JOIN_LOBBY";
const request = () => localStorage.getItem(REQUEST) as Request | null;
export const remember = (asked: Request) =>
  localStorage.setItem(REQUEST, asked);
export const forget = () => localStorage.removeItem(REQUEST);

interface Me {
  playerId: string;
  playerName: string;
  playerPhoto: string | null;
}

/**
 * Asks for the player's seat on a socket that has just opened. An earlier
 * create may have arrived with only its answer lost: the lobby is there then,
 * ignores a second one, and is joined. A seat the player had keeps its name
 * and photo when they join, so the ones they saved follow.
 */
export function ask(
  socket: PartySocket,
  me: Me,
  proof: { secret: string; returning: boolean },
) {
  const asked = request();
  const say = (message: object) => socket.send(JSON.stringify(message));
  if (asked === "CREATE_LOBBY") say({ type: asked, ...me, ...proof });
  say({ type: "JOIN_LOBBY", ...me, ...proof });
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
export function settle(seat: Player, me: Me, isPlaying: boolean) {
  const isMine =
    seat.name === me.playerName && seat.photoUrl === me.playerPhoto;
  if (isPlaying || isMine) forget();
}

/**
 * Takes back a request whose answer the player did not wait for: it may be on
 * its way already, or have arrived with its answer lost. Says whether there was
 * one: a seat that the phone came back to by itself stays.
 */
export function takeBack(socket: PartySocket) {
  const asked = request() !== null;
  if (asked) send(socket, { type: "LEAVE_LOBBY" });
  return asked;
}
