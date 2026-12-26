/**
 * This oracle owns a player's own name and photo in the lobby: the profile
 * change, and what joins, rejoins and leaves keep of it. It is checked on
 * the roster after each message, and owns setProfile in
 * party/machine/gameMachine.ts.
 *
 * ```ts
 * actor.send({ type: "UPDATE_PROFILE", playerId: "p2", name: "Anne", photoUrl: "a.png" }) // → p2 is Anne with a.png; no other seat changes
 * actor.send({ type: "JOIN_LOBBY", playerId: "p2", playerName: "p2", playerPhoto: null }) // → p2 rejoins as Anne with a.png
 * actor.send({ type: "UPDATE_PROFILE", playerId: "q9", name: "Bo", photoUrl: null }) // → nothing, q9 holds no seat
 * ```
 *
 * Why may a profile change touch only the sender's seat? The server sets a
 * message's playerId to the sender's own seat, so a phone renames itself.
 * A change that reached another seat, or anything else in the lobby, would
 * let one player rename another or upset the lobby.
 *
 * For every profile change in the lobby, only the sender's own name and
 * photo change, to the ones sent; a change from someone without a seat
 * changes nothing; a rejoin keeps the seat's name and photo. Decision by
 * Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: only the sender's own name
 * and photo change. The rejoin: party/machine/gameMachine.ts, addPlayer, "A
 * rejoin keeps the seat's profile; UPDATE_PROFILE changes it."
 *
 * The model keeps each seat's ID, name and photo in join order and predicts
 * the roster after every message; the check also holds that a profile
 * change leaves everything in the game but the roster as it was. The driver
 * opens a lobby of one to six seats and sends profile changes, joins,
 * rejoins under another name and leaves, from seats and from a stranger.
 *
 * Limits: the lobby never empties (the last seat does not leave), and a
 * profile change during a voyage is not judged.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { actorFailure, histories, id, join, voyage } from "./voyage";

const decision =
  "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-20: only the sender's own name and photo change.";
const STRANGER = "q9";
const MAX = 8;

// --- Histories --------------------------------------------------------------

type Kind = "profile" | "join" | "rejoin" | "leave";
// `by` picks a seat by index; MAX stands for a stranger.
type Step = {
  kind: Kind;
  by: number;
  name: string;
  photo: string | null;
};
type History = { size: number; steps: Step[] };
const arbitrary: fc.Arbitrary<History> = fc.record({
  size: fc.integer({ min: 1, max: 6 }),
  steps: fc.array(
    fc.record({
      kind: fc.oneof(
        { arbitrary: fc.constant<Kind>("profile"), weight: 4 },
        {
          arbitrary: fc.constantFrom<Kind>("join", "rejoin", "leave"),
          weight: 3,
        },
      ),
      by: fc.integer({ min: 0, max: MAX }),
      name: fc.constantFrom("Anne", "Bo", ""),
      photo: fc.constantFrom(null, "a.png", "b.png"),
    }),
    { maxLength: 20, size: "max" },
  ),
});

// --- Model ------------------------------------------------------------------

type Seat = { id: string; name: string; photoUrl: string | null };
type Move = { kind: Kind; id: string; name: string; photo: string | null };
type Plan = { size: number; moves: Move[] };

function resolve(h: History): Plan {
  let seats = Array.from({ length: h.size }, (_, i) => id(i));
  let joined = h.size;
  const moves: Move[] = [];
  for (const x of h.steps) {
    const who =
      x.by === MAX || seats.length === 0
        ? STRANGER
        : seats[x.by % seats.length];
    if (x.kind === "join") {
      moves.push({ ...x, id: id(joined) });
      seats = [...seats, id(joined++)];
    } else if (x.kind === "leave") {
      // The last seat stays, so the lobby never empties.
      if (who === STRANGER || seats.length === 1) continue;
      moves.push({ ...x, id: who });
      seats = seats.filter((s) => s !== who);
    } else if (x.kind === "rejoin") {
      // A stranger's join is a join, not a rejoin.
      if (who !== STRANGER) moves.push({ ...x, id: who });
    } else moves.push({ ...x, id: who });
  }
  return { size: h.size, moves };
}

function step(seats: Seat[], m: Move): Seat[] {
  switch (m.kind) {
    // Only the sender's own seat takes the new name and photo.
    case "profile":
      return seats.map((s) =>
        s.id === m.id ? { ...s, name: m.name, photoUrl: m.photo } : s,
      );
    // A new player joins under the name and photo they send; a rejoin
    // keeps the seat's.
    case "join":
      return [...seats, { id: m.id, name: m.name, photoUrl: m.photo }];
    case "rejoin":
      return seats;
    case "leave":
      return seats.filter((s) => s.id !== m.id);
  }
}

function model({ size, moves }: Plan) {
  let seats: Seat[] = Array.from({ length: size }, (_, i) => ({
    id: id(i),
    name: id(i),
    photoUrl: null,
  }));
  return moves.map((m) => {
    seats = step(seats, m);
    return seats;
  });
}

// --- Driver -----------------------------------------------------------------

function driver(
  { size, moves }: Plan,
  observe: (c: string, v: unknown) => void,
) {
  voyage(
    size,
    false,
    observe,
    (actor) => {
      // Everything in the game but the roster.
      const rest = () => {
        const { players: _, ...others } = actor.getSnapshot().context;
        return JSON.stringify([actor.getSnapshot().value, others]);
      };
      for (const m of moves) {
        const before = rest();
        if (m.kind === "profile")
          actor.send({
            type: "UPDATE_PROFILE",
            playerId: m.id,
            name: m.name,
            photoUrl: m.photo,
          });
        else if (m.kind === "leave")
          actor.send({ type: "LEAVE_LOBBY", playerId: m.id });
        else
          actor.send({
            ...join(m.id),
            playerName: m.name,
            playerPhoto: m.photo,
          });
        observe(
          "roster",
          actor.getSnapshot().context.players.map(({ id, name, photoUrl }) => ({
            id,
            name,
            photoUrl,
          })),
        );
        if (m.kind === "profile") observe("rest", rest() === before);
      }
    },
    0.25,
    true,
  );
}

// --- Histories by hand ------------------------------------------------------

const s = (kind: Kind, by = 0, name = "Anne", photo: string | null = null) => ({
  kind,
  by,
  name,
  photo,
});
const cases: Record<string, History> = {
  renamed: {
    size: 3,
    steps: [
      s("profile", 1, "Anne", "a.png"),
      s("profile", 1, "Bo"),
      s("profile", 0, ""),
    ],
  },
  stranger: { size: 3, steps: [s("profile", MAX, "Bo", "b.png")] },
  rejoined: {
    size: 3,
    steps: [s("profile", 2, "Anne", "a.png"), s("rejoin", 2, "Bo", "b.png")],
  },
  left: {
    size: 3,
    steps: [s("profile", 1, "Bo"), s("leave", 1), s("join", 0, "Bo", "b.png")],
  },
};

function reached({ moves }: Plan) {
  const out = new Set<string>();
  for (const m of moves) {
    if (m.kind === "profile")
      out.add(m.id === STRANGER ? "stranger" : "renamed");
    if (m.kind === "rejoin" && m.id !== STRANGER) out.add("rejoined");
    if (m.kind === "leave") out.add("left");
  }
  return [...out];
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Seat[][], Plan>({
  id: "profile",
  owns: [
    "party/machine/gameMachine.ts#setProfile",
    "party/machine/gameMachine.ts#gameMachine",
  ],
  law: {
    statement:
      "For every profile change in the lobby, only the sender's own name and photo change, to the ones sent; a change from someone without a seat changes nothing; a rejoin keeps the seat's name and photo.",
    authority: `${decision} party/machine/gameMachine.ts, addPlayer: "A rejoin keeps the seat's profile; UPDATE_PROFILE changes it."`,
    limits:
      "The lobby never empties, and a profile change during a voyage is not judged.",
  },
  histories: histories(arbitrary, cases),
  resolve,
  model,
  reached,
  driver,
  check: (_, trace, expected) =>
    differs(
      "error",
      "profile",
      trace.filter((x) => x.checkpoint === "error"),
      [],
    ) ??
    differs(
      "roster",
      "profile",
      trace.filter((x) => x.checkpoint === "roster").map((x) => x.value),
      expected,
    ) ??
    differs(
      "rest",
      "profile",
      trace.filter((x) => x.checkpoint === "rest").map((x) => x.value),
      trace.filter((x) => x.checkpoint === "rest").map(() => true),
    ) ??
    pass,
  calibrations: [
    {
      name: "wrong roster",
      law: "profile",
      history: { constructed: "renamed" },
      corrupt: (trace) =>
        trace.map((x) => (x.checkpoint === "roster" ? { ...x, value: [] } : x)),
    },
    {
      name: "lobby changed",
      law: "profile",
      history: { constructed: "renamed" },
      corrupt: (trace) =>
        trace.map((x) =>
          x.checkpoint === "rest" ? { ...x, value: false } : x,
        ),
    },
    ...actorFailure("profile", "renamed"),
  ],
});
