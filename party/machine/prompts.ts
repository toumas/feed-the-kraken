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
      return (
        status && {
          initiatorId: status.searcherId,
          targetPlayerId: status.targetPlayerId,
          denied: "errors.cabinSearchDenied",
        }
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

function asked(
  status: Omit<Prompt, "denied"> | undefined,
  denied: string,
): Prompt | undefined {
  return (
    status && {
      initiatorId: status.initiatorId,
      targetPlayerId: status.targetPlayerId,
      denied,
    }
  );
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
 * The notice the asker gets when the prompted player declines, read from the
 * context before the answer closes the prompt.
 */
export function denialNotice(
  context: GameContext,
  event: GameEvent,
): { to: string; message: string } | undefined {
  const prompt = promptFor(context, event.type);
  if (!answers(prompt, event) || (event as { confirmed?: boolean }).confirmed)
    return undefined;
  return { to: prompt.initiatorId, message: prompt.denied };
}
