import { describe, expect, it } from "vitest";
import { createActor } from "xstate";
import { gameMachine } from "./gameMachine";
import type { GameEvent } from "./types";

const actions: GameEvent[] = [
  { type: "FLOGGING_REQUEST", playerId: "host", targetPlayerId: "player-2" },
  {
    type: "CABIN_SEARCH_REQUEST",
    playerId: "host",
    targetPlayerId: "player-2",
  },
  { type: "START_CONVERSION", initiatorId: "host" },
  { type: "START_CULT_CABIN_SEARCH", initiatorId: "host" },
  { type: "START_CULT_GUNS_STASH", initiatorId: "host" },
  {
    type: "FEED_THE_KRAKEN_REQUEST",
    playerId: "host",
    targetPlayerId: "player-2",
  },
  {
    type: "OFF_WITH_TONGUE_REQUEST",
    playerId: "host",
    targetPlayerId: "player-2",
  },
];

describe("Presence during game actions", () => {
  it.each(actions)(
    "tracks connections during $type without resetting the action",
    (event) => {
      const actor = createActor(gameMachine).start();
      try {
        actor.send({
          type: "CREATE_LOBBY",
          playerId: "host",
          playerName: "Host",
          playerPhoto: null,
          code: "PRESENCE",
        });
        for (let i = 1; i < 5; i++) {
          actor.send({
            type: "JOIN_LOBBY",
            playerId: `player-${i}`,
            playerName: `Player ${i}`,
            playerPhoto: null,
          });
        }
        actor.send({ type: "START_GAME", playerId: "host" });
        actor.send(event);
        const activeState = actor.getSnapshot().value;
        expect(activeState).not.toEqual({ playing: "idle" });

        actor.send({ type: "PLAYER_DISCONNECTED", playerId: "player-2" });
        expect(
          actor.getSnapshot().context.players.find((p) => p.id === "player-2")
            ?.isOnline,
        ).toBe(false);
        expect(actor.getSnapshot().value).toEqual(activeState);

        actor.send({
          type: "JOIN_LOBBY",
          playerId: "player-2",
          playerName: "Player 2",
          playerPhoto: null,
        });
        expect(
          actor.getSnapshot().context.players.find((p) => p.id === "player-2")
            ?.isOnline,
        ).toBe(true);
        expect(actor.getSnapshot().value).toEqual(activeState);
      } finally {
        actor.stop();
      }
    },
  );
});
