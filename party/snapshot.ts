import type { Snapshot } from "xstate";
import { isBot } from "./machine/constants";
import type { GameContext } from "./machine/types";

/**
 * Starts every player of a restored game offline. The server that saved it
 * took every socket with it and could not report one closing; each player is
 * online again when their phone rejoins. No phone holds a bot, so bots stay
 * online. A game saved before 2026-12-25 kept no results and no list of whom
 * the host removed, so it starts with none.
 */
export function markPlayersOffline(
  snapshot: Snapshot<unknown>,
): Snapshot<unknown> {
  const persisted = snapshot as unknown as {
    context: Omit<GameContext, "results" | "kickedPlayerIds">;
  };
  return {
    ...persisted,
    context: {
      results: [],
      kickedPlayerIds: [],
      ...persisted.context,
      players: persisted.context.players.map((p) => ({
        ...p,
        isOnline: isBot(p.id),
      })),
    },
  } as unknown as Snapshot<unknown>;
}
