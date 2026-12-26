/**
 * This oracle owns who hosts after the host leaves, in the lobby, while roles
 * are picked and during a voyage. It is checked on the seats after every
 * message, and owns unseat in party/machine/gameMachine.ts.
 *
 * ```ts
 * actor.send({ type: "LEAVE_LOBBY", playerId: "p0" }) // → p1 hosts, when p0 hosted and p1 is online
 *   // → p2 hosts, when p1 is offline or a bot sits next
 *   // → the next seat hosts, when no other human is online
 * ```
 *
 * Why not simply the next seat? Only the host starts a voyage, resets it and
 * goes back to the lobby. A phone that is gone and a bot press nothing, so a
 * table whose host left on purpose would wait for them for good.
 *
 * Three parts decide the next host. The order: the seats after the host's,
 * then around to the ones before it. The badge: whether a seat shows Online.
 * The bots: they always show Online, but nobody plays them.
 *
 * For every host who leaves, the next online human in seat order hosts. If no
 * human is online, the next seat hosts. Decision by Tuomas Ukkola (GitHub
 * toumas), 2026-12-24. When another player leaves, a phone drops or returns,
 * or a player or a bot joins, the host stays the host, since only a leaving
 * host passes hosting on (the presence oracle's law: a drop changes nothing
 * apart from the badge).
 *
 * The model keeps the seats in order, each with its badge and whether a bot
 * holds it, and the host, and predicts who sits and who hosts after every
 * message. Hosting moves on several times in one history, so the host also
 * leaves from the middle and the end of the order.
 *
 * Limits: kicks are left out, as a host is never kicked. The last player's
 * leave empties the room, which the endgame oracle owns. A host whose phone
 * is gone without leaving stays the host.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import {
  actorFailure,
  calibration,
  check,
  histories,
  id,
  join,
  voyage,
} from "./voyage";

type Kind = "leave" | "drop" | "back" | "join" | "bot" | "start";
// `at` picks a seat, counted from the host's: 0 is the host.
type Step = { kind: Kind; at: number };
type History = { crew: number; manual: boolean; steps: Step[] };
const arbitrary: fc.Arbitrary<History> = fc.record({
  crew: fc.integer({ min: 1, max: 7 }),
  manual: fc.boolean(),
  steps: fc.array(
    fc.record({
      kind: fc.oneof(
        { arbitrary: fc.constant<Kind>("leave"), weight: 4 },
        { arbitrary: fc.constant<Kind>("drop"), weight: 4 },
        { arbitrary: fc.constantFrom<Kind>("back", "join"), weight: 2 },
        { arbitrary: fc.constantFrom<Kind>("bot", "start"), weight: 2 },
      ),
      // Half the messages come from the host.
      at: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 7 })),
    }),
    { maxLength: 16, size: "max" },
  ),
});

// --- Model ------------------------------------------------------------------

type Seat = { id: string; online: boolean; bot: boolean };
type State = {
  phase: "lobby" | "picking" | "voyage";
  seats: Seat[];
  host: string;
  joined: number;
};
type Move = { kind: Kind; seat: string; after: State };

const begin = (crew: number): State => ({
  phase: "lobby",
  seats: Array.from({ length: crew }, (_, i) => ({
    id: id(i),
    online: true,
    bot: false,
  })),
  host: id(0),
  joined: crew,
});
// The seats in order from one of them, around the table.
const from = (seats: Seat[], first: string) => {
  const i = seats.findIndex((s) => s.id === first);
  return [...seats.slice(i), ...seats.slice(0, i)];
};

// One message, or null when it is not sent: only a human leaves, drops or
// returns, never as the last seat; players and bots join in the lobby; the
// host starts a table of five or more, whose counts then fit.
function step(s: State, kind: Kind, seat: Seat, manual: boolean): State | null {
  const lobby = s.phase === "lobby";
  const set = (online: boolean) => ({
    ...s,
    seats: s.seats.map((x) => (x.id === seat.id ? { ...x, online } : x)),
  });
  switch (kind) {
    case "leave": {
      const [, ...others] = from(s.seats, seat.id);
      if (seat.bot || others.length === 0) return null;
      const heir = others.find((x) => x.online && !x.bot) ?? others[0];
      return {
        ...s,
        // A leave calls the picks off.
        phase: s.phase === "picking" ? "lobby" : s.phase,
        seats: s.seats.filter((x) => x.id !== seat.id),
        host: seat.id === s.host ? heir.id : s.host,
      };
    }
    case "drop":
      return seat.bot ? null : set(false);
    case "back":
      return seat.bot ? null : set(true);
    case "join":
      return lobby
        ? {
            ...s,
            seats: [...s.seats, { id: id(s.joined), online: true, bot: false }],
            joined: s.joined + 1,
          }
        : null;
    case "bot": {
      if (!lobby || s.host !== seat.id) return null;
      // The first bot-n that no seat holds.
      let n = 1;
      while (s.seats.some((x) => x.id === `bot-${n}`)) n++;
      return {
        ...s,
        seats: [...s.seats, { id: `bot-${n}`, online: true, bot: true }],
      };
    }
    case "start":
      return lobby && s.host === seat.id && s.seats.length >= 5
        ? { ...s, phase: manual ? "picking" : "voyage" }
        : null;
  }
}

function resolve({ crew, manual, steps }: History) {
  const moves: Move[] = [];
  let s = begin(crew);
  for (const { kind, at } of steps) {
    const order = from(s.seats, s.host);
    const seat = order[at % order.length];
    const after = step(s, kind, seat, manual);
    if (!after) continue;
    moves.push({ kind, seat: kind === "join" ? id(s.joined) : seat.id, after });
    s = after;
  }
  return { crew, manual, moves };
}
type Plan = ReturnType<typeof resolve>;

const record = ({ seats, host }: State) => ({
  seats: seats.map((s) => s.id),
  hosts: [host],
});

// --- Histories by hand ------------------------------------------------------

const all = (...steps: (Kind | [Kind, number])[]): Step[] =>
  steps.map((s) =>
    typeof s === "string" ? { kind: s, at: 0 } : { kind: s[0], at: s[1] },
  );
const table = (crew: number, steps: Step[], manual = false): History => ({
  crew,
  manual,
  steps,
});
const cases: Record<string, History> = {
  "next seat": table(3, all("leave")),
  "past an offline seat": table(4, all(["drop", 1], "leave")),
  "past a bot": table(1, all("bot", "join", "leave")),
  "nobody online": table(3, all(["drop", 1], ["drop", 2], "leave")),
  "only bots": table(1, all("bot", "bot", "leave")),
  // p2 hosts, p1 comes back, and p2 leaves: p3 is next, not p1.
  "from the middle": table(5, all(["drop", 1], "leave", ["back", 3], "leave")),
  // p2 hosts from the last seat: around to p1.
  "around the table": table(3, all(["drop", 1], "leave", ["back", 1], "leave")),
  "in the picks": table(6, all("start", ["drop", 1], "leave"), true),
  "in a voyage": table(6, all("start", ["drop", 1], "leave")),
  "someone else": table(4, all(["drop", 0], ["leave", 2])),
};

function reached({ crew, moves }: Plan) {
  const out = new Set<string>();
  let s = begin(crew);
  for (const { kind, seat, after } of moves) {
    const before = s;
    s = after;
    if (kind !== "leave") continue;
    if (seat !== before.host) {
      out.add("someone else");
      continue;
    }
    const [, next, ...rest] = from(before.seats, seat);
    const heir = [next, ...rest].find((x) => x.id === after.host) as Seat;
    const place = (x: string) => before.seats.findIndex((y) => y.id === x);
    if (heir.bot || !heir.online)
      out.add(
        rest.every((x) => x.bot) && heir.bot ? "only bots" : "nobody online",
      );
    else if (heir === next) out.add("next seat");
    else out.add(next.bot ? "past a bot" : "past an offline seat");
    if (place(heir.id) < place(seat)) out.add("around the table");
    else if (before.seats.slice(0, place(seat)).some((x) => x.online && !x.bot))
      out.add("from the middle");
    if (before.phase === "picking") out.add("in the picks");
    if (before.phase === "voyage") out.add("in a voyage");
  }
  return [...out];
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, unknown[], Plan>({
  id: "host-leaves",
  owns: ["party/machine/gameMachine.ts#unseat"],
  law: {
    statement:
      "For every host who leaves, the next online human in seat order hosts. If no human is online, the next seat hosts.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: this law.",
    limits:
      "Seat order goes around the table from the host's own seat. Kicks are left out, and the last player's leave is the endgame oracle's.",
  },
  histories: histories(arbitrary, cases),
  resolve,
  model: ({ moves }) => moves.map(({ after }) => record(after)),
  reached,
  driver: ({ crew, manual, moves }, observe) =>
    voyage(
      crew,
      manual,
      observe,
      (actor) => {
        for (const { kind, seat: playerId } of moves) {
          if (kind === "back" || kind === "join") actor.send(join(playerId));
          else
            actor.send({
              type: (
                {
                  leave: "LEAVE_LOBBY",
                  drop: "PLAYER_DISCONNECTED",
                  bot: "ADD_BOT",
                  start: "START_GAME",
                } as const
              )[kind],
              playerId,
            });
          const { players } = actor.getSnapshot().context;
          observe("host", {
            seats: players.map((p) => p.id),
            hosts: players.filter((p) => p.isHost).map((p) => p.id),
          });
        }
      },
      0.25,
      true,
    ),
  check: (_, trace, expected) => check("host-leaves", trace, "host", expected),
  calibrations: [
    ...calibration("host-leaves", "past an offline seat", "host", {
      seats: [id(1), id(2), id(3)],
      hosts: [id(1)],
    }),
    ...actorFailure("host-leaves", "in a voyage"),
  ],
});
