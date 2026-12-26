/**
 * This oracle owns the rule that an eliminated player is out of the game:
 * nothing they send during play changes it. It compares the whole game, state
 * and context, after every step of a voyage with the same voyage where their
 * messages were never sent. It owns isInGame in gameMachine.
 *
 * ```ts
 * actor.send({ type: "DENIAL_OF_COMMAND", playerId: "p4" }) // → p4 eliminated
 * actor.send({ type: "CLAIM_CULT_CABIN_SEARCH_ROLE", playerId: "p4", role: "CAPTAIN" }) // → nothing changes
 * actor.send({ type: "CABIN_SEARCH_REQUEST", playerId: "p4", targetPlayerId: "p1" }) // → nothing changes
 * actor.send({ type: "SUBMIT_CULT_GUNS_STASH_ACTION", playerId: "p4", answer: "a" }) // → nothing changes
 * ```
 *
 * Why compare with a second voyage instead of checking that one message did
 * nothing? Because the harm comes later. An eliminated player who claims
 * Captain in the Cult Cabin Search changes no phase at once, but the next
 * living Captain claim then cancels the whole search as an invalid
 * distribution, and if nobody else claims Captain the search starts with an
 * eliminated officer whose role the Cult Leader sees.
 *
 * Two parts decide the comparison: the voyage, which every living player
 * plays the same in both runs, and the ghost messages, which only the first
 * run sends. A ghost message is any play message from a seat that Denial of
 * Command eliminated before the scene began.
 *
 * For every play message from an eliminated player (asking for the Captain's
 * cabin search, starting or answering a conversion, starting either Cult
 * ritual, claiming a cabin role, tapping Ready, allocating guns, answering a
 * quiz, cancelling, answering a prompt, asking for a removal and Denial of
 * Command), nothing in the game changes (Decision by Tuomas Ukkola, GitHub
 * tuk-solita, 2026-12-18: an eliminated player is out of the game, gone for
 * good; the screens hide every action from them, app/[lng]/game/page.tsx
 * and GameView.tsx:116 "You've been eliminated and cannot perform actions.").
 * Leaving the game and the host's table controls (Reset Game, Back to Lobby,
 * calling off a request) stay open to them: the host runs the table even
 * when out of the game.
 *
 * The driver plays each history twice on a fresh six-seat voyage with
 * Math.random and Date.now fixed, so both runs deal and time the same. It
 * eliminates the history's seats, sets the scene with living players (idle,
 * the Captain's cabin search, a removal request, a conversion and its quiz,
 * the Cult Cabin Search's setup and quiz, the Guns Stash's Ready check and
 * allocation), then plays the steps; the second run skips the ghost steps.
 * A step may also let 31 seconds pass, so quizzes end and are scored with
 * whatever ghost answers were kept. After every step both runs record the
 * machine state and the whole context, and the check requires them equal.
 *
 * Limits: a player eliminated during the steps acts in both runs, so only
 * seats eliminated before the scene are ghosts; a ghost's dropped connection
 * (PLAYER_DISCONNECTED) is presence, not play, and is not sent. GameServer's
 * sockets are not driven.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { calibration, id, voyage } from "./voyage";

const SEATS = 6;
const scenes = [
  "idle",
  "captainSearch",
  "removal",
  "conversion",
  "conversionQuiz",
  "cultSetup",
  "cultQuiz",
  "gunsWaiting",
  "gunsAllocation",
] as const;
type Scene = (typeof scenes)[number];
const kinds = [
  "DENIAL_OF_COMMAND",
  "CABIN_SEARCH_REQUEST",
  "CABIN_SEARCH_RESPONSE",
  "FLOGGING_REQUEST",
  "FLOGGING_CONFIRMATION_RESPONSE",
  "FEED_THE_KRAKEN_REQUEST",
  "FEED_THE_KRAKEN_RESPONSE",
  "OFF_WITH_TONGUE_REQUEST",
  "OFF_WITH_TONGUE_RESPONSE",
  "START_CONVERSION",
  "RESPOND_CONVERSION",
  "SUBMIT_CONVERSION_ACTION",
  "START_CULT_CABIN_SEARCH",
  "CLAIM_CULT_CABIN_SEARCH_ROLE",
  "CANCEL_CULT_CABIN_SEARCH",
  "SUBMIT_CULT_CABIN_SEARCH_ACTION",
  "START_CULT_GUNS_STASH",
  "CONFIRM_CULT_GUNS_STASH_READY",
  "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION",
  "SUBMIT_CULT_GUNS_STASH_ACTION",
  "CANCEL_CULT_GUNS_STASH",
  // Not a message: 31 seconds pass in both runs.
  "TICK",
] as const;
type Kind = (typeof kinds)[number];
// `flag` picks the message's choice: a cabin role, yes or no, an answer, a
// gun count, or a conversion's pick or quiz answer.
type Step = { kind: Kind; by: number; target: number; flag: number };
type History = { out: number[]; scene: Scene; steps: Step[] };

const seat = fc.integer({ min: 0, max: SEATS - 1 });
const arbitrary: fc.Arbitrary<History> = fc.record({
  out: fc.uniqueArray(seat, { minLength: 1, maxLength: 2 }),
  scene: fc.constantFrom(...scenes),
  steps: fc.array(
    fc.record({
      kind: fc.constantFrom(...kinds),
      by: seat,
      target: seat,
      flag: fc.integer({ min: 0, max: 3 }),
    }),
    { maxLength: 10, size: "max" },
  ),
});

const ghost = (h: History, s: Step) =>
  s.kind !== "TICK" && h.out.includes(s.by);
const alive = (h: History) =>
  [...Array(SEATS).keys()].filter((s) => !h.out.includes(s)).map(id);
const roles = ["CAPTAIN", "NAVIGATOR", "LIEUTENANT", "CREW"] as const;
const answer = (flag: number) => "abcd"[flag];

// The message a step sends. The server stamps every message with the
// sender's seat, initiatorId included, so a step's sender is its seat.
function message({ kind, by, target, flag }: Step) {
  const playerId = id(by);
  const to = id(target);
  const yes = flag % 2 === 1;
  switch (kind) {
    case "CABIN_SEARCH_REQUEST":
    case "FLOGGING_REQUEST":
    case "FEED_THE_KRAKEN_REQUEST":
    case "OFF_WITH_TONGUE_REQUEST":
      return { type: kind, playerId, targetPlayerId: to };
    case "CABIN_SEARCH_RESPONSE":
      return { type: kind, playerId, searcherId: to, confirmed: yes };
    case "FLOGGING_CONFIRMATION_RESPONSE":
      return { type: kind, playerId, hostId: to, confirmed: yes };
    case "FEED_THE_KRAKEN_RESPONSE":
    case "OFF_WITH_TONGUE_RESPONSE":
      return { type: kind, playerId, captainId: to, confirmed: yes };
    case "START_CONVERSION":
    case "START_CULT_CABIN_SEARCH":
    case "START_CULT_GUNS_STASH":
      return { type: kind, initiatorId: playerId };
    case "RESPOND_CONVERSION":
      return { type: kind, playerId, accept: yes };
    case "SUBMIT_CONVERSION_ACTION":
      return yes
        ? { type: kind, playerId, action: "ANSWER_QUIZ", answer: answer(flag) }
        : { type: kind, playerId, action: "PICK_PLAYER", targetId: to };
    case "CLAIM_CULT_CABIN_SEARCH_ROLE":
      return { type: kind, playerId, role: roles[flag] };
    case "SUBMIT_CULT_CABIN_SEARCH_ACTION":
    case "SUBMIT_CULT_GUNS_STASH_ACTION":
      return { type: kind, playerId, answer: answer(flag) };
    case "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION":
      return { type: kind, playerId, distribution: { [to]: flag } };
    default:
      return { type: kind, playerId };
  }
}

// The living players' messages that set each scene.
function scene(h: History) {
  const [first, second] = alive(h);
  const living = alive(h);
  const cabin = { type: "START_CULT_CABIN_SEARCH", initiatorId: first };
  const guns = { type: "START_CULT_GUNS_STASH", initiatorId: first };
  const conversion = { type: "START_CONVERSION", initiatorId: first };
  return {
    idle: [],
    captainSearch: [
      { type: "CABIN_SEARCH_REQUEST", playerId: first, targetPlayerId: second },
    ],
    removal: [
      {
        type: "FEED_THE_KRAKEN_REQUEST",
        playerId: first,
        targetPlayerId: second,
      },
    ],
    conversion: [conversion],
    conversionQuiz: [
      conversion,
      ...living.map((p) => ({
        type: "RESPOND_CONVERSION",
        playerId: p,
        accept: true,
      })),
    ],
    cultSetup: [cabin],
    cultQuiz: [
      cabin,
      ...living.map((p, i) => ({
        type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
        playerId: p,
        role: roles[Math.min(i, 3)],
      })),
    ],
    gunsWaiting: [guns],
    gunsAllocation: [
      guns,
      ...living.map((p) => ({
        type: "CONFIRM_CULT_GUNS_STASH_READY",
        playerId: p,
      })),
    ],
  }[h.scene];
}

// Both runs play the same voyage; only the first sends the ghost steps. Each
// records the machine state and the whole context after every step.
function play(
  h: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
  try {
    for (const [checkpoint, ghosts] of [
      ["with", true],
      ["without", false],
    ] as const) {
      voyage(SEATS, false, observe, (actor, clock) => {
        type Event = Parameters<typeof actor.send>[0];
        const record = () => {
          const snap = actor.getSnapshot();
          observe(
            checkpoint,
            JSON.parse(JSON.stringify([snap.value, snap.context])),
          );
        };
        for (const s of h.out)
          actor.send({ type: "DENIAL_OF_COMMAND", playerId: id(s) });
        for (const event of scene(h)) actor.send(event as Event);
        record();
        for (const s of h.steps) {
          if (s.kind === "TICK") clock.increment(31_000);
          else if (ghosts || !ghost(h, s)) actor.send(message(s) as Event);
          record();
        }
      });
    }
  } finally {
    now.mockRestore();
  }
}

// Each scene with ghosts acting in it, and the living players going on.
const g = (kind: Kind, by: number, target = 0, flag = 0): Step => ({
  kind,
  by,
  target,
  flag,
});
const tick = g("TICK", 0);
const cases: Record<Scene, History> = {
  idle: {
    out: [4],
    scene: "idle",
    steps: [
      g("CABIN_SEARCH_REQUEST", 4, 1),
      g("START_CONVERSION", 4),
      g("START_CULT_CABIN_SEARCH", 4),
      g("START_CULT_GUNS_STASH", 4),
      g("FEED_THE_KRAKEN_REQUEST", 4, 1),
      g("DENIAL_OF_COMMAND", 4),
      g("START_CULT_GUNS_STASH", 0),
    ],
  },
  captainSearch: {
    out: [4],
    scene: "captainSearch",
    steps: [
      g("CABIN_SEARCH_RESPONSE", 4, 0, 1),
      g("CABIN_SEARCH_RESPONSE", 1, 0, 1),
    ],
  },
  removal: {
    out: [4],
    scene: "removal",
    steps: [
      g("FEED_THE_KRAKEN_RESPONSE", 4, 0, 1),
      g("FEED_THE_KRAKEN_RESPONSE", 1, 0, 1),
    ],
  },
  conversion: {
    out: [4],
    scene: "conversion",
    steps: [g("RESPOND_CONVERSION", 4, 0, 1), g("RESPOND_CONVERSION", 4, 0, 0)],
  },
  conversionQuiz: {
    out: [4],
    scene: "conversionQuiz",
    steps: [
      g("SUBMIT_CONVERSION_ACTION", 4, 1, 0),
      g("SUBMIT_CONVERSION_ACTION", 4, 0, 1),
      tick,
    ],
  },
  // The ghost claims Captain first; the living players then claim every role.
  cultSetup: {
    out: [4],
    scene: "cultSetup",
    steps: [
      g("CLAIM_CULT_CABIN_SEARCH_ROLE", 4, 0, 0),
      g("CLAIM_CULT_CABIN_SEARCH_ROLE", 0, 0, 0),
      g("CLAIM_CULT_CABIN_SEARCH_ROLE", 1, 0, 1),
      g("CLAIM_CULT_CABIN_SEARCH_ROLE", 2, 0, 2),
      g("CANCEL_CULT_CABIN_SEARCH", 4),
      g("CLAIM_CULT_CABIN_SEARCH_ROLE", 3, 0, 3),
      g("CLAIM_CULT_CABIN_SEARCH_ROLE", 5, 0, 3),
    ],
  },
  cultQuiz: {
    out: [4],
    scene: "cultQuiz",
    steps: [g("SUBMIT_CULT_CABIN_SEARCH_ACTION", 4, 0, 0), tick],
  },
  gunsWaiting: {
    out: [4],
    scene: "gunsWaiting",
    steps: [
      g("CONFIRM_CULT_GUNS_STASH_READY", 4),
      g("CANCEL_CULT_GUNS_STASH", 4),
    ],
  },
  gunsAllocation: {
    out: [4],
    scene: "gunsAllocation",
    steps: [
      g("SUBMIT_CULT_GUNS_STASH_DISTRIBUTION", 4, 1, 2),
      g("SUBMIT_CULT_GUNS_STASH_ACTION", 4, 0, 0),
      tick,
    ],
  },
};

const law = "eliminated-no-effect";
oracleProperty<History, boolean[]>({
  id: law,
  owns: [
    "party/machine/gameMachine.ts#isInGame",
    "party/machine/gameMachine.ts#gameMachine",
  ],
  law: {
    statement:
      "For every play message from an eliminated player, nothing in the game changes: after every step, the voyage is the same as the voyage where the message was never sent.",
    authority:
      'Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-18: an eliminated player is out of the game, gone for good; the host keeps Reset Game, Back to Lobby and calling off a request. app/[lng]/game/page.tsx hides every play screen from an eliminated player; app/components/GameView.tsx:116 "You\'ve been eliminated and cannot perform actions."',
    limits:
      "Six seats on the automatic deal with Math.random and Date.now fixed. Ghosts are the seats eliminated before the scene; a player eliminated during the steps acts in both runs. Leaving, the host's table controls and dropped connections are not sent. GameServer's sockets are not driven.",
  },
  histories: {
    arbitrary,
    runs: 100,
    fixedSeeds: [1212],
    bases: 1,
    states: [...scenes],
    constructed: scenes.map((name) => ({
      name,
      enters: [name],
      build: (): History => cases[name],
    })),
  },
  // A scene counts once a ghost acts in it.
  reached: (h) => (h.steps.some((s) => ghost(h, s)) ? [h.scene] : []),
  // The plan: which steps are ghost messages. The check compares the runs.
  model: (h) => h.steps.map((s) => ghost(h, s)),
  driver: play,
  check: (_, trace) => {
    const seen = (checkpoint: string) =>
      trace.filter((x) => x.checkpoint === checkpoint).map((x) => x.value);
    return (
      differs(
        "error",
        law,
        trace.filter((x) => x.checkpoint === "error"),
        [],
      ) ??
      differs("with", law, seen("with"), seen("without")) ??
      pass
    );
  },
  calibrations: calibration(law, "cultQuiz", "with", "unchanged"),
});
