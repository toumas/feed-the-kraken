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
  /** The player asked for a seat here, and the phone has yet to see it. */
  asked: boolean;
  /** The player asked to join on this connection, not the phone by itself. */
  joining: boolean;
  /** The phone has seen its player at the table. */
  taken: boolean;
}

export const NO_SEAT: Seat = { asked: false, joining: false, taken: false };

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

/**
 * Takes back a request to join whose answer the player did not wait for: it
 * may be on its way already. A seat that the phone came back to stays.
 */
export function takeBack(socket: PartySocket, seat: Seat) {
  if (seat.asked) send(socket, { type: "LEAVE_LOBBY" });
}
