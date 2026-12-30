import { describe, expect, it } from "vitest";
import { steer } from "../../oracles/pilot";
import type { Organ } from "./gut";
import { leaveShop, purchase, ROOMS, type Run, start, tick, turn } from "./run";
import type { Dir } from "./snake";

/** Asks for turns, and returns those that count. */
const turns = (run: Run, ...dirs: Dir[]) => dirs.reduce(turn, run).turns;

describe("steering", () => {
  it("takes two quick turns, one per step", () => {
    let run = turn(turn(start(1), "up"), "left");
    const [head] = run.room.board.cells;
    run = tick(run).run;
    expect(run.room.board.cells[0]).toBe(head - 15);
    expect(run.turns).toEqual(["left"]);
  });

  it("never turns the snake back on its neck", () => {
    expect(turns(start(1), "left")).toEqual([]);
    expect(turns(start(1), "up", "down")).toEqual(["up"]);
  });

  it("ignores the way it already goes, and a third turn", () => {
    expect(turns(start(1), "right")).toEqual([]);
    expect(turns(start(1), "up", "up")).toEqual(["up"]);
    expect(turns(start(1), "up", "right", "down")).toEqual(["up", "right"]);
  });
});

describe("a wall", () => {
  /** Out of the hole on the left edge, one step on, up, and into the edge. */
  function hit() {
    let run = tick(start(1)).run;
    run = tick(turn(run, "up")).run;
    run = tick(turn(run, "left")).run;
    return tick(run).run;
  }

  it("stops the snake until the player turns", () => {
    const run = hit();
    expect(run.blocked).toBe("left");
    expect(tick(run)).toEqual({ run, events: [] });
    const on = tick(turn(run, "up")).run;
    expect(on.blocked).toBeNull();
    expect(on.room.board.cells[0]).toBe(run.room.board.cells[0] - 15);
  });

  it("is not hit twice by a turn towards it", () => {
    expect(turns(hit(), "left")).toEqual([]);
  });

  it("lets the snake go on the way it went before", () => {
    let run = tick(start(1)).run;
    run = tick(tick(tick(tick(turn(run, "up")).run).run).run).run;
    // Along the top edge, then into it.
    while (run.room.board.cells[0] >= 15 && !run.blocked) run = tick(run).run;
    run = tick(turn(run, "right")).run;
    const before = { ...run, turns: ["up" as const] };
    const stopped = tick(before).run;
    if (stopped.phase === "lost") return;
    expect(stopped.blocked).toBe("up");
    expect(turns(stopped, "right")).toEqual(["right"]);
    expect(turns(stopped, "left")).toEqual([]);
  });
});

/** Plays a room to its end for a player who eats, then leaves. */
function playRoom(run: Run) {
  let now = run;
  while (now.phase === "room") {
    const goal = now.room.exit === null ? "food" : "exit";
    now = tick({ ...now, turns: [steer(now.room, goal)] }).run;
  }
  return now;
}

describe("a run", () => {
  it("offers three organs, no two alike, after a room", () => {
    const run = playRoom(start(3));
    expect(run.phase).toBe("shop");
    const organs = run.offers.map(({ organ }) => organ);
    expect(new Set<Organ>(organs).size).toBe(3);
  });

  it("takes the body with its new organ into the next room", () => {
    const shop = playRoom(start(3));
    const [offer] = shop.offers;
    const bought = purchase(shop, offer, 1);
    expect(bought.offers).not.toContain(offer);
    expect(bought.body[1]).toBe(offer.organ);
    const next = leaveShop(bought);
    expect(next.level).toBe(1);
    expect(next.phase).toBe("room");
    expect(next.room.board.body).toEqual(bought.body);
    expect(next.room.quota).toBe(ROOMS[1].quota);
  });

  it("changes nothing when an organ cannot be bought", () => {
    const shop = playRoom(start(3));
    expect(purchase(shop, shop.offers[0], 0)).toBe(shop);
  });

  it("is won when the snake leaves the last room", () => {
    const run = start(3);
    const last = { ...run, level: ROOMS.length - 1 };
    expect(playRoom(last).phase).toBe("won");
  });

  it("is lost when the snake starves", () => {
    const run = start(3);
    const room = { ...run.room, steps: 1 };
    expect(tick({ ...run, room }).run.phase).toBe("lost");
  });

  it("plays the same for the same seed", () => {
    expect(playRoom(start(3))).toEqual(playRoom(start(3)));
    expect(start(4).room.board.food).not.toEqual(start(3).room.board.food);
  });
});
