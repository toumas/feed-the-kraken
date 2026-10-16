import { afterEach, expect, it, vi } from "vitest";
import { createActor } from "xstate";
import { gameMachine } from "./gameMachine";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("converts an original Cultist once and excludes them from subsequent choices and fallback", () => {
  vi.useFakeTimers();
  const actor = createActor(gameMachine).start();
  try {
    actor.send({
      type: "CREATE_LOBBY",
      playerId: "p0",
      playerName: "P0",
      playerPhoto: null,
      code: "ELEVEN",
    });
    for (let i = 1; i < 11; i++)
      actor.send({
        type: "JOIN_LOBBY",
        playerId: `p${i}`,
        playerName: `P${i}`,
        playerPhoto: null,
      });
    actor.send({
      type: "SET_ROLE_DISTRIBUTION_MODE",
      playerId: "p0",
      mode: "manual",
    });
    actor.send({ type: "START_GAME", playerId: "p0" });
    const roles = [
      "CULT_LEADER",
      "CULTIST",
      ...Array(5).fill("SAILOR"),
      ...Array(4).fill("PIRATE"),
    ] as const;
    for (let i = 0; i < 11; i++) {
      actor.send({ type: "SELECT_ROLE", playerId: `p${i}`, role: roles[i] });
      actor.send({ type: "CONFIRM_ROLE", playerId: `p${i}` });
    }
    const begin = () => {
      actor.send({ type: "START_CONVERSION", initiatorId: "p0" });
      for (let i = 1; i < 11; i++)
        actor.send({
          type: "RESPOND_CONVERSION",
          playerId: `p${i}`,
          accept: true,
        });
    };
    begin();
    actor.send({
      type: "SUBMIT_CONVERSION_ACTION",
      playerId: "p0",
      action: "PICK_PLAYER",
      targetId: "p1",
    });
    expect(
      actor.getSnapshot().context.conversionStatus?.round?.leaderChoice,
    ).toBe("p1");
    vi.advanceTimersByTime(31_000);
    expect(actor.getSnapshot().context.convertedPlayerIds).toEqual(["p1"]);
    begin();
    actor.send({
      type: "SUBMIT_CONVERSION_ACTION",
      playerId: "p0",
      action: "PICK_PLAYER",
      targetId: "p1",
    });
    expect(
      actor.getSnapshot().context.conversionStatus?.round?.leaderChoice,
    ).toBeNull();
    vi.spyOn(Math, "random").mockReturnValue(0);
    vi.advanceTimersByTime(31_000);
    expect(
      actor.getSnapshot().context.conversionStatus?.round?.result
        ?.convertedPlayerId,
    ).not.toBe("p1");
    expect(new Set(actor.getSnapshot().context.convertedPlayerIds).size).toBe(
      2,
    );
  } finally {
    actor.stop();
  }
});
