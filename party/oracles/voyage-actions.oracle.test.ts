/**
 * This oracle owns what a phone knows of the table's rules for the Captain's
 * actions: which are used up, which request waits, and whether the voyage is
 * over. The action screens close, or refuse a tap, by what it says.
 *
 * ```ts
 * flog("p3"); isUsedUp(lobby, "FLOGGING") // → true, as the table takes no more
 * search("p1"); isUsedUp(lobby, "CABIN_SEARCH") // → false: a voyage has two
 * ask("FLOGGING", "p3"); openRequest(lobby) // → the one that p3 must answer
 * ```
 *
 * Who keeps the two in step? The table decides, and the phone guesses the
 * same from its view. If they differ, a screen stays open for a request that
 * the table drops without a word, or closes one that it would have taken.
 *
 * For every action screen, if the action is no longer possible, the screen
 * closes or says why. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26.
 *
 * The model counts what was carried out: two searches, two feedings, one
 * flogging and one tongue in a voyage. The driver plays the requests on the
 * real machine, and after each step asks both the phone's functions, given a
 * player's view, and the machine itself whether it takes one more.
 *
 * Limits: who can be asked is the action-screens oracle's. A denial of
 * command is never used up.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { LobbyState } from "../../app/types";
import {
  hasCultWon,
  isUsedUp,
  openRequest,
} from "../../app/utils/voyage-actions";
import { viewFor } from "../visibility";
import { calibration, check, histories, id, voyage } from "./voyage";

const LAW = "voyage-actions";

// --- Histories --------------------------------------------------------------

const ACTIONS = {
  CABIN_SEARCH: {
    asks: "CABIN_SEARCH_REQUEST",
    answers: "CABIN_SEARCH_RESPONSE",
    asker: "searcherId",
    times: 2,
  },
  FEED_KRAKEN: {
    asks: "FEED_THE_KRAKEN_REQUEST",
    answers: "FEED_THE_KRAKEN_RESPONSE",
    asker: "captainId",
    times: 2,
  },
  FLOGGING: {
    asks: "FLOGGING_REQUEST",
    answers: "FLOGGING_CONFIRMATION_RESPONSE",
    asker: "hostId",
    times: 1,
  },
  OFF_WITH_TONGUE: {
    asks: "OFF_WITH_TONGUE_REQUEST",
    answers: "OFF_WITH_TONGUE_RESPONSE",
    asker: "captainId",
    times: 1,
  },
} as const;
type Action = keyof typeof ACTIONS;
const NAMES = Object.keys(ACTIONS) as Action[];
type Step =
  | { does: "asks"; action: Action; leader?: boolean }
  | { does: "yes" | "no" | "reset" };
const steps: fc.Arbitrary<Step[]> = fc.array(
  fc.oneof(
    fc.record({
      does: fc.constant("asks" as const),
      action: fc.constantFrom(...NAMES),
      leader: fc.integer({ min: 0, max: 5 }).map(
        (n) => n === 5,
        (leader) => (leader ? 5 : 0),
      ),
    }),
    fc.record({ does: fc.constantFrom("yes", "yes", "no", "reset") }),
  ),
  { maxLength: 12, size: "max" },
);
const ask = (action: Action, leader = false): Step => ({
  does: "asks",
  action,
  leader,
});
const [yes, no, reset]: Step[] = [
  { does: "yes" },
  { does: "no" },
  { does: "reset" },
];
const twice = (action: Action) => [ask(action), yes, ask(action), yes];
const cases: Record<string, Step[]> = {
  "CABIN_SEARCH used up": twice("CABIN_SEARCH"),
  "FEED_KRAKEN used up": twice("FEED_KRAKEN"),
  "FLOGGING used up": twice("FLOGGING"),
  "OFF_WITH_TONGUE used up": twice("OFF_WITH_TONGUE"),
  "CABIN_SEARCH refused": [ask("CABIN_SEARCH"), no],
  "FEED_KRAKEN refused": [ask("FEED_KRAKEN"), no],
  "FLOGGING refused": [ask("FLOGGING"), no],
  "OFF_WITH_TONGUE refused": [ask("OFF_WITH_TONGUE"), no],
  "cult wins": [ask("FEED_KRAKEN", true), yes],
  "new voyage": [ask("FLOGGING"), yes, ask("FEED_KRAKEN", true), yes, reset],
};

// --- Model ------------------------------------------------------------------

interface Look {
  /** What the phone holds to be used up, and what the table still takes. */
  used: Action[];
  taken: Action[];
  waits: string | null;
  /** Whether a denial of command is used up. */
  denial: boolean;
  won: boolean;
}
function walk(history: readonly Step[]) {
  const reached = new Set<string>();
  let done = {
    CABIN_SEARCH: 0,
    FEED_KRAKEN: 0,
    FLOGGING: 0,
    OFF_WITH_TONGUE: 0,
  };
  let waits: { action: Action; leader: boolean } | null = null;
  let won = false;
  const isUsed = (a: Action) => done[a] === ACTIONS[a].times;
  const looks = history.map((step): Look => {
    if (step.does === "asks" && !waits && !isUsed(step.action) && !won)
      waits = { action: step.action, leader: step.leader === true };
    if (step.does === "no" && waits) {
      reached.add(`${waits.action} refused`);
      waits = null;
    }
    if (step.does === "yes" && waits) {
      done[waits.action]++;
      if (isUsed(waits.action)) reached.add(`${waits.action} used up`);
      if (waits.action === "FEED_KRAKEN" && waits.leader) {
        won = true;
        reached.add("cult wins");
      }
      waits = null;
    }
    if (step.does === "reset") {
      if (won) reached.add("new voyage");
      done = {
        CABIN_SEARCH: 0,
        FEED_KRAKEN: 0,
        FLOGGING: 0,
        OFF_WITH_TONGUE: 0,
      };
      waits = null;
      won = false;
    }
    return {
      used: NAMES.filter(isUsed),
      taken: NAMES.filter((a) => !isUsed(a) && !waits && !won),
      waits: waits && ACTIONS[waits.action].asks,
      denial: false,
      won,
    };
  });
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

const SEATS = 11;
function driver(
  history: readonly Step[],
  observe: (checkpoint: string, value: unknown) => void,
) {
  voyage(SEATS, false, observe, (actor) => {
    const context = () => actor.getSnapshot().context;
    // The Cult Leader, the Captain who asks, and somebody not asked before.
    const leader = () =>
      Object.entries(context().originalRoles ?? {}).find(
        ([, role]) => role === "CULT_LEADER",
      )?.[0] as string;
    const captain = () => (leader() === id(0) ? id(1) : id(0));
    let turn = 1;
    const fresh = () => {
      const { players } = context();
      const able = players.filter(
        (p) =>
          !p.isEliminated &&
          p.hasTongue &&
          p.id !== leader() &&
          p.id !== captain(),
      );
      return able[turn % able.length].id;
    };
    const request = (action: Action, targetPlayerId: string) =>
      ({
        type: ACTIONS[action].asks,
        playerId: captain(),
        targetPlayerId,
      }) as never;
    let asked: { action: Action; target: string } | null = null;
    for (const step of history) {
      if (step.does === "asks") {
        const target = step.leader ? leader() : fresh();
        const message = request(step.action, target);
        if (actor.getSnapshot().can(message)) asked = { ...step, target };
        actor.send(message);
        turn++;
      } else if (step.does === "reset") {
        actor.send({ type: "RESET_GAME", playerId: id(0) });
        asked = null;
      } else if (asked) {
        const { answers, asker } = ACTIONS[asked.action];
        actor.send({
          type: answers,
          playerId: asked.target,
          [asker]: captain(),
          confirmed: step.does === "yes",
        } as never);
        asked = null;
      }
      const snapshot = actor.getSnapshot();
      const lobby = viewFor(id(2), snapshot).context as unknown as LobbyState;
      const waiting = openRequest(lobby);
      observe("look", {
        used: NAMES.filter((action) => isUsedUp(lobby, action)),
        taken: NAMES.filter((a) => snapshot.can(request(a, fresh()))),
        waits: waiting
          ? asked && waiting.targetPlayerId === asked.target
            ? ACTIONS[asked.action].asks
            : "another request"
          : null,
        denial: isUsedUp(lobby, "DENIAL"),
        won: hasCultWon(lobby),
      });
    }
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<Step[], Look[]>({
  id: LAW,
  owns: ["app/utils/voyage-actions.ts"],
  law: {
    statement:
      "For every action of a voyage, the phone holds it to be used up exactly when the table takes it no more.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: if the action is no longer possible, the screen closes or says why.",
    limits:
      "Who can be asked is the action-screens oracle's. A denial of command is never used up.",
  },
  histories: histories(steps, cases),
  model: (history) => walk(history).looks,
  reached: (history) => walk(history).reached,
  driver,
  check: (_, trace, looks) => check(LAW, trace, "look", looks),
  calibrations: calibration(LAW, "FLOGGING refused", "look", {
    used: ["FLOGGING"],
    taken: [],
    waits: null,
    denial: false,
    won: false,
  }),
});
