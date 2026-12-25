import { vi } from "vitest";
import { createActor, SimulatedClock } from "xstate";
import type { RoleCounts } from "../../app/types";
import { gameMachine } from "../machine/gameMachine";
import { id, join } from "./parts";

export * from "./parts";

type Actor = ReturnType<typeof createActor<typeof gameMachine>>;
export type Observe = (checkpoint: string, value: unknown) => void;

// Isolate each history. In particular, role shuffling and quiz selection must
// not change a replay. Timers only advance when the driver advances the clock.
export function voyage(
  n: number,
  manual: boolean,
  observe: Observe,
  run: (actor: Actor, clock: SimulatedClock) => void,
  draw = 0.25,
  lobby = false,
  name = id,
  // Counts the host sets before Start, for an oracle whose deal needs one
  // composition where the table allows two.
  counts?: RoleCounts,
) {
  const clock = new SimulatedClock();
  const actor = createActor(gameMachine, { clock });
  const random = vi.spyOn(Math, "random").mockReturnValue(draw);
  actor.subscribe({ error: (error) => observe("error", String(error)) });
  try {
    actor.start();
    actor.send({ ...join(name(0)), type: "CREATE_LOBBY", code: "TEST" });
    for (let i = 1; i < n; i++) actor.send(join(name(i)));
    if (manual)
      actor.send({
        type: "SET_ROLE_DISTRIBUTION_MODE",
        playerId: name(0),
        mode: "manual",
      });
    if (counts)
      actor.send({ type: "SET_ROLE_COUNTS", playerId: name(0), counts });
    if (!lobby) actor.send({ type: "START_GAME", playerId: name(0) });
    run(actor, clock);
  } catch (error) {
    observe("error", String(error));
  } finally {
    actor.stop();
    random.mockRestore();
  }
}
