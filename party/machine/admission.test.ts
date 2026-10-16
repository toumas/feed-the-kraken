import { describe, expect, it } from "vitest";
import { createActor } from "xstate";
import { gameMachine } from "./gameMachine";

function createVoyage(manual = false) {
  const actor = createActor(gameMachine).start();
  actor.send({
    type: "CREATE_LOBBY",
    playerId: "host",
    playerName: "Host",
    playerPhoto: null,
    code: "ADMIT",
  });
  for (let i = 1; i < 5; i++)
    actor.send({
      type: "JOIN_LOBBY",
      playerId: `player-${i}`,
      playerName: `Player ${i}`,
      playerPhoto: null,
    });
  if (manual)
    actor.send({
      type: "SET_ROLE_DISTRIBUTION_MODE",
      playerId: "host",
      mode: "manual",
    });
  actor.send({ type: "START_GAME", playerId: "host" });
  return actor;
}

describe("Voyage admission", () => {
  it.each([false, true])(
    "rejects new players after starting (manual: %s)",
    (manual) => {
      const actor = createVoyage(manual);
      try {
        const before = actor.getSnapshot();
        actor.send({
          type: "JOIN_LOBBY",
          playerId: "late",
          playerName: "Late",
          playerPhoto: null,
        });
        expect(actor.getSnapshot().context.players).toEqual(
          before.context.players,
        );
        expect(actor.getSnapshot().context.roleCounts).toEqual(
          before.context.roleCounts,
        );
        expect(actor.getSnapshot().context.assignments).toEqual(
          before.context.assignments,
        );
        expect(actor.getSnapshot().context.roleSelectionStatus).toEqual(
          before.context.roleSelectionStatus,
        );
      } finally {
        actor.stop();
      }
    },
  );

  it("allows an existing player to reconnect without changing their role", () => {
    const actor = createVoyage();
    try {
      const role = actor.getSnapshot().context.assignments?.["player-1"];
      actor.send({ type: "PLAYER_DISCONNECTED", playerId: "player-1" });
      actor.send({
        type: "JOIN_LOBBY",
        playerId: "player-1",
        playerName: "Returned",
        playerPhoto: null,
      });
      expect(actor.getSnapshot().context.players).toHaveLength(5);
      expect(
        actor.getSnapshot().context.players.find((p) => p.id === "player-1")
          ?.isOnline,
      ).toBe(true);
      expect(actor.getSnapshot().context.assignments?.["player-1"]).toBe(role);
    } finally {
      actor.stop();
    }
  });
});
