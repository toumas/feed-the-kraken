import { openRequest } from "../../app/utils/voyage-actions";
import type { GameContext, GameEvent } from "./types";

/** A request that waits for one player's answer. */
export interface Prompt {
  initiatorId: string;
  targetPlayerId: string;
  /** What the asker is told when the target declines. */
  denied: string;
}

/** The open prompt that an answer event replies to, if any. */
export function promptFor(
  context: GameContext,
  type: GameEvent["type"],
): Prompt | undefined {
  switch (type) {
    case "CABIN_SEARCH_RESPONSE": {
      const status = context.captainCabinSearchStatus;
      return asked(
        status && { ...status, initiatorId: status.searcherId },
        "errors.cabinSearchDenied",
      );
    }
    case "FLOGGING_CONFIRMATION_RESPONSE":
      return asked(context.floggingStatus, "errors.floggingDenied");
    case "FEED_THE_KRAKEN_RESPONSE":
      return asked(context.feedTheKrakenStatus, "errors.feedTheKrakenDenied");
    case "OFF_WITH_TONGUE_RESPONSE":
      return asked(context.offWithTongueStatus, "errors.offWithTongueDenied");
    default:
      return undefined;
  }
}

// A request is open only while it waits for its answer: a finished one keeps
// its status for the result screen, and an answer to it answers nothing.
function asked(
  status: (Omit<Prompt, "denied"> & { state: string }) | undefined,
  denied: string,
): Prompt | undefined {
  return status?.state === "PENDING"
    ? {
        initiatorId: status.initiatorId,
        targetPlayerId: status.targetPlayerId,
        denied,
      }
    : undefined;
}

// The server sets playerId on every client event to the sending seat.
const sender = (event: GameEvent) => (event as { playerId?: string }).playerId;

// Whether the event answers this open prompt as its target.
function answers(
  prompt: Prompt | undefined,
  event: GameEvent,
): prompt is Prompt {
  return prompt !== undefined && prompt.targetPlayerId === sender(event);
}

/** Only the player a prompt asked may answer it. */
export function isPromptedPlayer(context: GameContext, event: GameEvent) {
  return answers(promptFor(context, event.type), event);
}

/**
 * Whether the sender asked for the request that `response` answers, so they
 * may withdraw it. Only a waiting request asks this, so it is always there.
 */
export function isAsker(
  context: GameContext,
  event: GameEvent,
  response: GameEvent["type"],
) {
  return (promptFor(context, response) as Prompt).initiatorId === sender(event);
}

/** The taps that the table takes only while no request is open. */
const ONE_AT_A_TIME: GameEvent["type"][] = [
  "START_CONVERSION",
  "START_CULT_GUNS_STASH",
  "START_CULT_CABIN_SEARCH",
  "DENIAL_OF_COMMAND",
  "CABIN_SEARCH_REQUEST",
  "FLOGGING_REQUEST",
  "FEED_THE_KRAKEN_REQUEST",
  "OFF_WITH_TONGUE_REQUEST",
];
/**
 * Whether a tap comes to nothing, as another request got to the table first.
 * The phone did not know of it yet, so its player is told. The second of two
 * quick taps on one request is not late: the first is what waits.
 */
export function isTooLate(context: GameContext, event: GameEvent) {
  const request = openRequest(context);
  return (
    request !== undefined &&
    ONE_AT_A_TIME.includes(event.type) &&
    !(
      askerOf(request) === sender(event) &&
      targetOf(event) === request.targetPlayerId
    )
  );
}
const askerOf = (request: NonNullable<ReturnType<typeof openRequest>>) =>
  "searcherId" in request ? request.searcherId : request.initiatorId;
const targetOf = (event: GameEvent) =>
  (event as { targetPlayerId?: string }).targetPlayerId;

/** What `to`, who asked, is told. */
export type Denial = { to: string; message: string };

/**
 * The notice the asker gets when the prompted player declines, read from the
 * context before the answer closes the prompt.
 */
export function denialNotice(
  context: GameContext,
  event: GameEvent,
): Denial | undefined {
  const prompt = promptFor(context, event.type);
  if (!answers(prompt, event) || (event as { confirmed?: boolean }).confirmed)
    return undefined;
  return { to: prompt.initiatorId, message: prompt.denied };
}
