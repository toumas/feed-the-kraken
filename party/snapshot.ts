import type { Snapshot } from "xstate";
import { isBot } from "./machine/constants";
import type { GameContext } from "./machine/types";

/**
 * Starts every player of a restored game offline. The server that saved it
 * took every socket with it and could not report one closing; each player is
 * online again when their phone rejoins. No phone holds a bot, so bots stay
 * online.
 */
export function markPlayersOffline(
  snapshot: Snapshot<unknown>,
): Snapshot<unknown> {
  const persisted = snapshot as unknown as { context: GameContext };
  return {
    ...persisted,
    context: {
      ...persisted.context,
      players: persisted.context.players.map((p) => ({
        ...p,
        isOnline: isBot(p.id),
      })),
    },
  } as unknown as Snapshot<unknown>;
}
