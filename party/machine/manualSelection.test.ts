import { describe, expect, it } from "vitest";
import { createActor } from "xstate";
import { gameMachine } from "./gameMachine";

describe("Manual role reservations", () => {
  it("does not consume another copy when reopening the same role choice", () => {
    const actor = createActor(gameMachine).start();
    try {
      actor.send({
        type: "CREATE_LOBBY",
        playerId: "host",
        playerName: "Host",
        playerPhoto: null,
        code: "MANUAL",
      });
      for (let i = 1; i < 5; i++)
        actor.send({
          type: "JOIN_LOBBY",
          playerId: `player-${i}`,
          playerName: `Player ${i}`,
          playerPhoto: null,
        });
      actor.send({
        type: "SET_ROLE_DISTRIBUTION_MODE",
        playerId: "host",
        mode: "manual",
      });
      actor.send({ type: "START_GAME", playerId: "host" });
      actor.send({ type: "SELECT_ROLE", playerId: "host", role: "SAILOR" });
      const reserved =
        actor.getSnapshot().context.roleSelectionStatus?.availableRoles;
      actor.send({ type: "SELECT_ROLE", playerId: "host", role: "SAILOR" });
      expect(
        actor.getSnapshot().context.roleSelectionStatus?.availableRoles,
      ).toEqual(reserved);
    } finally {
      actor.stop();
    }
  });
});
