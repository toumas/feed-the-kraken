import { MAX_NAME_LENGTH } from "../app/types";
import { isBot } from "./machine/constants";
import type { GameEvent } from "./machine/types";

/** Which seat each connection holds, and the secret that claims each seat. */
export interface Identity {
  seats: Map<string, string>;
  secrets: Map<string, string>;
}

export type Admission =
  | { kind: "forward"; event: GameEvent; offline?: string }
  | { kind: "reject"; error: string }
  | { kind: "drop" };

/**
 * What no phone may send. Only the server reports a connection going (a
 * return is a JOIN_LOBBY) and resumes a quiz. XState's own events would stop
 * the game for everyone or end a quiz early, and it throws on the wildcard.
 */
const isServerOnly = (type: string) =>
  ["PLAYER_DISCONNECTED", "RESUME_QUIZ", "*"].includes(type) ||
  type.startsWith("xstate.");

const isName = (name: unknown) =>
  typeof name === "string" && name.length <= MAX_NAME_LENGTH;

/** Several times the size of a photo from the camera. */
const MAX_PHOTO_LENGTH = 200_000;
/** A picture in the message itself, or none. */
const isPhoto = (photo: unknown) =>
  photo == null ||
  (typeof photo === "string" &&
    photo.startsWith("data:image/") &&
    photo.length <= MAX_PHOTO_LENGTH);

const CABIN_ROLES: unknown[] = ["CAPTAIN", "NAVIGATOR", "LIEUTENANT", "CREW"];
const isCabinRole = (role: unknown) => CABIN_ROLES.includes(role);

export function createIdentity(secrets: Record<string, string> = {}): Identity {
  return { seats: new Map(), secrets: new Map(Object.entries(secrets)) };
}

/**
 * Decide what the game receives for one client message. A player ID is
 * public, so it never proves who sent a message: joining with the seat's
 * secret binds the connection to a seat, and that seat is the sender of
 * everything the connection sends afterwards. A join that moves the
 * connection off another seat names that seat in offline when no other tab
 * holds it. No secret opens a bot's seat. Every phone draws the players'
 * names, photos and cabin roles, and a page cannot draw just anything, so a
 * message with one that no page of the app sends is dropped.
 */
export function admit(
  identity: Identity,
  connectionId: string,
  message: unknown,
): Admission {
  if (typeof message !== "object" || message === null) return { kind: "drop" };
  const { secret, ...fields } = message as Record<string, unknown>;
  const type = fields.type;
  if (typeof type !== "string" || isServerOnly(type)) return { kind: "drop" };

  if (type === "CREATE_LOBBY" || type === "JOIN_LOBBY") {
    const seat = fields.playerId;
    if (typeof seat !== "string" || typeof secret !== "string" || !secret)
      return { kind: "reject", error: "errors.seatSecretRequired" };
    const known = identity.secrets.get(seat);
    if (isBot(seat) || (known !== undefined && known !== secret))
      return { kind: "reject", error: "errors.seatTaken" };
    if (!isName(fields.playerName) || !isPhoto(fields.playerPhoto))
      return { kind: "drop" };
    identity.secrets.set(seat, secret);
    // A tab that joins as another seat leaves the one it held.
    const left = release(identity, connectionId);
    identity.seats.set(connectionId, seat);
    return {
      kind: "forward",
      event: fields as GameEvent,
      offline: left === seat ? undefined : left,
    };
  }

  const seat = identity.seats.get(connectionId);
  if (!seat) return { kind: "drop" };
  if (
    (type === "UPDATE_PROFILE" &&
      !(isName(fields.name) && isPhoto(fields.photoUrl))) ||
    (type === "CLAIM_CULT_CABIN_SEARCH_ROLE" && !isCabinRole(fields.role))
  )
    return { kind: "drop" };
  return {
    kind: "forward",
    event: {
      ...fields,
      playerId: seat,
      ...("initiatorId" in fields ? { initiatorId: seat } : {}),
    } as GameEvent,
  };
}

/**
 * Forget a closed connection. Returns the seat that went offline: a player may
 * have several tabs open, and only the last one leaving makes them offline.
 */
export function release(
  identity: Identity,
  connectionId: string,
): string | undefined {
  const seat = identity.seats.get(connectionId);
  identity.seats.delete(connectionId);
  return seat && ![...identity.seats.values()].includes(seat)
    ? seat
    : undefined;
}
