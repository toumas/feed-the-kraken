import { describe, expect, it } from "vitest";
import { type Game, newGame, pass, steer } from "./game";

/** Lets time pass in frames of 10 ms, and counts the steps of the snake. */
function play(game: Game, ms: number) {
  let now = game;
  let steps = 0;
  for (let t = 0; t < ms; t += 10) {
    const { run } = now;
    now = pass(now, 10).game;
    if (now.run !== run) steps += 1;
  }
  return { game: now, steps };
}

describe("a game in real time", () => {
  it("waits for the first turn, which may be the way the snake looks", () => {
    const game = newGame(1);
    expect(play(game, 1000).steps).toBe(0);
    expect(play(steer(game, "right"), 1000).steps).toBeGreaterThan(4);
  });

  it("goes at a third of the pace in slow motion", () => {
    const game = steer(newGame(1), "right");
    const fast = play(game, 1700).steps;
    const slow = play({ ...game, isSlow: true }, 1700).steps;
    // The first step comes at once.
    expect(fast).toBe(1 + 10);
    expect(slow).toBe(1 + 3);
  });

  it("runs out of slow motion, and gets it back once it is let go", () => {
    const game = { ...steer(newGame(1), "right"), focus: 0.1, isSlow: true };
    const spent = play(game, 600).game;
    expect(spent.isSlow).toBe(false);
    expect(spent.focus).toBeLessThan(0.05);
    expect(play(spent, 600).game.focus).toBeGreaterThan(spent.focus);
  });

  it("stands still while it is paused", () => {
    const game = { ...steer(newGame(1), "right"), isPaused: true };
    expect(play(game, 1000).steps).toBe(0);
    expect(steer(game, "up")).toBe(game);
  });
});
