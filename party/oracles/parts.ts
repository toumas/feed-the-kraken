import {
  differs,
  type GeneratedHistories,
  type Observation,
  pass,
} from "@tanstack/oracles";
import type { Arbitrary } from "fast-check";

// What the oracles share without loading the machine: an oracle that judges
// whether the machine can be created at all imports this, not ./voyage.

export const decision =
  "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-12: ";
export const id = (i: number) => `p${i}`;
export const join = (playerId: string) => ({
  type: "JOIN_LOBBY" as const,
  playerId,
  playerName: playerId,
  playerPhoto: null,
});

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
