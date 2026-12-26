/**
 * This oracle owns the roles that Team Composition shows during a voyage: the
 * ones that were dealt, from the first moment to the last.
 *
 * ```ts
 * deal 4 Sailors, 3 Pirates and a Cult Leader // → shows 4, 3 and 1
 * actor.send({ type: "LEAVE_LOBBY", playerId: "p3" }) // → still 4, 3 and 1
 * actor.send({ type: "BACK_TO_LOBBY", playerId: "p0" }) // → the counts for seven
 * ```
 *
 * Why not count one role fewer when somebody leaves? Nobody may know which
 * one: the table would have to guess, and showed a crew that was neither the
 * one dealt nor the one left, or gave the leaver's role away.
 *
 * For every voyage, Team Composition shows the roles as dealt, whoever
 * leaves. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26.
 *
 * The model takes the counts from the roles each seat was dealt, read once as
 * the voyage begins, and expects them after everything that follows. The
 * driver deals on the real machine, automatically or by hand, with the
 * table's counts or the host's, lets players leave, be fed to the Kraken and
 * return, resets, and reads what the page would show.
 *
 * Limits: the voyage lasts until the host goes back to the lobby or the last
 * player leaves. The lobby's counts are the deal oracle's.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { Role, RoleCounts } from "../../app/types";
import { calibration, histories, id, join, voyage } from "./voyage";

const LAW = "composition-as-dealt";
const ROLES: Role[] = ["SAILOR", "PIRATE", "CULT_LEADER", "CULTIST"];

// --- Histories --------------------------------------------------------------

const arbitrary = fc.record({
  seats: fc.integer({ min: 5, max: 12 }),
  edited: fc.boolean(), // the host moves two Sailors to the other side
  byHand: fc.boolean(),
  acts: fc.array(
    fc.record({
      does: fc.constantFrom("leaves", "leaves", "fed", "returns", "reset"),
      who: fc.integer({ min: 0, max: 11 }),
    }),
    { maxLength: 6 },
  ),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;
const plain = { seats: 8, edited: false, byHand: false };
const leave = (...who: number[]) =>
  who.map((w) => ({ does: "leaves" as const, who: w }));
const cases: Record<string, History> = {
  "one leaves": { ...plain, acts: leave(3) },
  "several leave": { ...plain, seats: 11, acts: leave(0, 4, 2) },
  "edited counts": { ...plain, edited: true, acts: leave(5) },
  "by hand": { ...plain, byHand: true, acts: leave(1) },
  "five seats": { ...plain, seats: 5, acts: leave(4) },
  "then reset": { ...plain, acts: [...leave(3), { does: "reset", who: 0 }] },
};

function reached({ seats, edited, byHand, acts }: History) {
  const gone = new Set<number>();
  let reset = false;
  for (const { does, who } of acts) {
    if (does === "leaves" && gone.size < seats - 1) gone.add(who % seats);
    if (does === "reset" && gone.size) reset = true;
  }
  if (!gone.size) return [];
  return [
    gone.size > 1 ? "several leave" : "one leaves",
    ...(edited ? ["edited counts"] : []),
    ...(byHand ? ["by hand"] : []),
    ...(seats === 5 ? ["five seats"] : []),
    ...(reset ? ["then reset"] : []),
  ];
}

// --- Driver -----------------------------------------------------------------

const tally = (roles: Role[]) =>
  Object.fromEntries(
    ROLES.map((role) => [role, roles.filter((r) => r === role).length]),
  );
function driver(h: History, observe: (c: string, v: unknown) => void) {
  const counts: RoleCounts = {
    SAILOR: h.seats - 4,
    PIRATE: 2,
    CULT_LEADER: 1,
    CULTIST: 1,
  };
  voyage(
    h.seats,
    h.byHand,
    observe,
    (actor) => {
      const context = () => actor.getSnapshot().context;
      if (h.byHand) {
        const deck = ROLES.flatMap((role) =>
          Array<Role>(context().roleCounts[role]).fill(role),
        );
        for (const [i, role] of deck.entries()) {
          actor.send({ type: "SELECT_ROLE", playerId: id(i), role });
          actor.send({ type: "CONFIRM_ROLE", playerId: id(i) });
        }
      }
      observe("dealt", tally(Object.values(context().originalRoles ?? {})));
      const look = () => observe("shown", { ...context().roleCounts });
      look();
      for (const { does, who } of h.acts) {
        const { players } = context();
        const playerId = id(who % h.seats);
        const seat = players.find((p) => p.id === playerId);
        if (does === "leaves" && players.length > 1)
          actor.send({ type: "LEAVE_LOBBY", playerId });
        if (does === "returns") actor.send(join(playerId));
        if (does === "reset")
          actor.send({
            type: "RESET_GAME",
            playerId: players.find((p) => p.isHost)?.id as string,
          });
        if (does === "fed" && seat)
          actor.send({ type: "DENIAL_OF_COMMAND", playerId });
        look();
      }
    },
    0.25,
    false,
    id,
    h.edited ? counts : undefined,
  );
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, number>({
  id: LAW,
  owns: [
    "party/machine/gameMachine.ts#walkOut",
    "party/machine/gameMachine.ts#unseat",
  ],
  law: {
    statement:
      "For every voyage, Team Composition shows the roles as dealt, whoever leaves.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: during a voyage, Team Composition shows the roles as dealt, whoever leaves.",
    limits:
      "From the deal until the voyage ends, for 5 to 12 seats. The lobby's counts are the deal oracle's.",
  },
  histories: histories(arbitrary, cases),
  // How many looks there are: each must show the deal, observed on its own.
  model: (h) => h.acts.length + 1,
  reached,
  driver,
  check: (_, trace, looks) => {
    const seen = (c: string) =>
      trace.filter((x) => x.checkpoint === c).map((x) => x.value);
    return (
      differs("error", LAW, seen("error"), []) ??
      differs(
        "shown",
        LAW,
        seen("shown"),
        Array(looks).fill(seen("dealt")[0]),
      ) ??
      pass
    );
  },
  calibrations: calibration(LAW, "one leaves", "shown", {
    SAILOR: 3,
    PIRATE: 3,
    CULT_LEADER: 1,
    CULTIST: 0,
  }),
});
