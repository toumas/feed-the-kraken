import {
  differs,
  type GeneratedHistories,
  type Observation,
  pass,
} from "@tanstack/oracles";
import type { Arbitrary } from "fast-check";
import { vi } from "vitest";
import { createActor, SimulatedClock } from "xstate";
import type { RoleCounts } from "../../app/types";
import { gameMachine } from "../machine/gameMachine";

export const decision =
  "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-12: ";
export const id = (i: number) => `p${i}`;
export const join = (playerId: string) => ({
  type: "JOIN_LOBBY" as const,
  playerId,
  playerName: playerId,
  playerPhoto: null,
});
// A seeded generator (mulberry32) stands in for Math.random, so a history
// replays the same draws.
export function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

export function histories<H>(
  arbitrary: Arbitrary<H>,
  cases: Record<string, H>,
): GeneratedHistories<H> {
  return {
    arbitrary,
    runs: 100,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([name, value]) => ({
      name,
      enters: [name],
      build: () => value,
    })),
  };
}

// Corrupt one public observation on a known clean history. The same check
// that evaluates real traces must reject the wrong answer under this law.
export function calibration(
  law: string,
  constructed: string,
  checkpoint: string,
  wrong: unknown,
) {
  return [
    {
      name: `incorrect ${checkpoint}`,
      law,
      history: { constructed },
      corrupt: (trace: readonly Observation[]) =>
        trace.map((item) =>
          item.checkpoint === checkpoint ? { checkpoint, value: wrong } : item,
        ),
    },
  ];
}
export function check(
  law: string,
  trace: readonly Observation[],
  checkpoint: string,
  expected: unknown,
) {
  const errors = trace.filter((x) => x.checkpoint === "error");
  return (
    differs("error", law, errors, []) ??
    differs(
      checkpoint,
      law,
      trace.filter((x) => x.checkpoint === checkpoint).map((x) => x.value),
      expected,
    ) ??
    pass
  );
}

export function actorFailure(law: string, constructed: string) {
  return [
    {
      name: "actor failure",
      law,
      history: { constructed },
      corrupt: (trace: readonly Observation[]) => [
        ...trace,
        { checkpoint: "error", value: "failure" },
      ],
    },
  ];
}
