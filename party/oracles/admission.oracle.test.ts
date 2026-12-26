/**
 * This oracle owns admission and manual reset in gameMachine. Each new
 * seat shows exactly as it joined, each later join must preserve the roster
 * and deal, and each reset must leave an unfinished deal playable.
 *
 * ```ts
 * actor.send({type:"JOIN_LOBBY",playerId:"new",playerName:"New",playerPhoto:"data:…"})
 *   // → in the lobby: a new seat with that name and photo, Online, fresh, notRole null
 *   // → no change after start
 * actor.send({type:"RESET_GAME"}) // → still selecting when the deal is unfinished
 * ```
 *
 * Why check a selection after reset? A stale SELECTING screen can survive
 * even after the actor stops accepting choices.
 * For every new seat (the lobby's creator, a joining player, or a bot) the
 * roster shows it exactly as it joined: its name and photo (a bot: Bot n and
 * no photo), Online, hosting only when it created the lobby, in the game,
 * convertible, tongue intact, and notRole null, never missing. Decision by
 * Tuomas Ukkola (GitHub tuk-solita), 2026-12-19, in the shape of Player in
 * app/types.ts. Screens only test notRole for a value, so a missing one
 * looks the same there; the record a phone receives is what differs.
 * For every started voyage, a late player cannot enter (admission.test.ts).
 * For every returning player, the same seat comes online with the same role
 * (admission.test.ts, reconnect).
 * For every incomplete deal, reset is ignored and the next selection works.
 * Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-12: ignore reset
 * until roles are finalized.
 * For every valid sequence, events complete without actor errors.
 *
 * The new-seat law records the newest seat after each join, as JSON, the
 * way the server sends it, so a field left undefined is missing; joiners
 * send their own photo or none. An ordered roster predicts membership. Compare assignments and reservations
 * across events because automatic deals may shuffle freely. Vary repeated
 * joins, drops and resets at 5–12 seats. Socket identity and profile edits
 * belong to the transport and are outside the actor contract.
 */
import { differs, oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { createActor } from "xstate";
import { gameMachine } from "../machine/gameMachine";
import {
  actorFailure,
  calibration,
  check,
  decision,
  histories,
  id,
  join,
  voyage,
} from "./voyage";

const arbitrary = fc.record({
  size: fc.integer({ min: 5, max: 12 }),
  manual: fc.boolean(),
  seat: fc.nat(11),
  events: fc.array(fc.constantFrom("late", "return", "again", "reset"), {
    minLength: 1,
    maxLength: 10,
    size: "max",
  }),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;
const cases: Record<string, History> = {
  automatic: {
    size: 5,
    manual: false,
    seat: 0,
    events: ["late", "return", "reset"],
  },
  selecting: { size: 5, manual: true, seat: 1, events: ["late", "return"] },
  // The seat's connection is still open when the same player joins again.
  again: { size: 5, manual: false, seat: 2, events: ["again", "return"] },
  restart: { size: 6, manual: false, seat: 3, events: ["reset", "late"] },
  reset: { size: 5, manual: true, seat: 1, events: ["reset"] },
  reserved: {
    size: 12,
    manual: true,
    seat: 11,
    events: ["return", "reset", "reset", "late"],
  },
};
for (const [field, statement, authority] of [
  [
    "late",
    "For every voyage an unknown join preserves the roster and deal.",
    "party/machine/admission.test.ts:31",
  ],
  [
    "return",
    "For every disconnection the seat goes offline, and every join by a known player, connected or not, brings the original seat online with its profile and the deal unchanged.",
    `party/machine/admission.test.ts:62 and party/machine/presence.test.ts. ${decision.replace("2026-12-12", "2026-12-16")}A rejoin does not change the name or photo.`,
  ],
  [
    "reset",
    "For every incomplete manual deal reset is ignored and selection remains usable; for every dealt voyage the host's reset returns to play with the deal restored and every seat revived.",
    `${decision}Ignore reset until roles are finalized. party/machine/gameMachine.test.ts:1391-1410`,
  ],
  [
    "error",
    "For every valid admission sequence no event throws.",
    "party/machine/admission.test.ts",
  ],
] as const) {
  const law = `admission-${field}`;
  oracleProperty<History, unknown[]>({
    id: law,
    owns: [
      "party/machine/gameMachine.ts#gameMachine",
      "party/machine/gameMachine.ts#atTable",
      "party/machine/gameMachine.ts#hasDealtRoles",
      "party/machine/gameMachine.ts#setOnline",
      "party/machine/gameMachine.ts#createPlayer",
    ],
    law: {
      statement,
      authority,
      limits:
        "5–12 seats, stable IDs, no profile edits in the lobby. A dealt voyage is an automatic deal; manual deals are not finalized.",
    },
    histories: histories(arbitrary, cases),
    reached: ({ manual, events }) => [
      ...(!manual ? ["automatic"] : ["selecting"]),
      ...(events.includes("again") ? ["again"] : []),
      ...(!manual && events.includes("reset") ? ["restart"] : []),
      ...(manual && events.includes("reset") ? ["reset"] : []),
      ...(manual && events.slice(1).includes("reset") ? ["reserved"] : []),
    ],
    model: ({ events, size, manual, seat }) => {
      const roster = (away?: number) =>
        Array.from({ length: size }, (_, i) => [
          id(i),
          i !== away,
          id(i),
          null,
        ]);
      return events.flatMap((e): unknown[] => {
        if (field === "reset")
          return manual
            ? [[true, "SELECTING", "SAILOR"]]
            : e === "reset"
              ? [[true, false]]
              : [];
        if (field === "return")
          return e === "return"
            ? [roster(seat % size), roster()]
            : e === "again"
              ? [roster()]
              : [];
        return e === field ? [roster()] : [];
      });
    },
    driver({ events, seat, size, manual }, observe) {
      voyage(size, manual, observe, (actor) => {
        const playerId = id(seat % size);
        const snapshot = () => actor.getSnapshot();
        const deal = () => {
          const {
            assignments,
            originalRoles,
            roleCounts,
            roleSelectionStatus,
          } = snapshot().context;
          return {
            assignments,
            originalRoles,
            roleCounts,
            roleSelectionStatus,
          };
        };
        const roster = () =>
          snapshot().context.players.map((p) => [
            p.id,
            p.isOnline,
            p.name,
            p.photoUrl,
          ]);
        const checkpoint = (event: string) =>
          event === "again" ? "return" : event;
        for (const event of events) {
          if (checkpoint(event) === field) observe("before", deal());
          if (event === "return") {
            actor.send({ type: "PLAYER_DISCONNECTED", playerId });
            observe("return", roster());
          }
          if (event === "reset") {
            if (!manual) actor.send({ type: "DENIAL_OF_COMMAND", playerId });
            actor.send({ type: "RESET_GAME", playerId: id(0) });
            if (!manual)
              observe("reset", [
                snapshot().matches({ playing: "idle" }),
                snapshot().context.players.some((p) => p.isEliminated),
              ]);
          } else if (event === "late") actor.send(join("late"));
          // A returning player may arrive with a different profile.
          else
            actor.send({
              ...join(playerId),
              playerName: "Renamed",
              playerPhoto: "data:image/png;base64,",
            });
          if (checkpoint(event) === field) observe("after", deal());
          if (manual) {
            actor.send({ type: "SELECT_ROLE", playerId, role: "SAILOR" });
            const status = snapshot().context.roleSelectionStatus;
            observe("reset", [
              snapshot().matches({ playing: "roleSelection" }),
              status?.state,
              status?.selections[playerId]?.role,
            ]);
          }
          if (event !== "reset") observe(checkpoint(event), roster());
        }
      });
    },
    check: (_, trace, expected) => {
      const values = (key: string) =>
        trace.filter((t) => t.checkpoint === key).map((t) => t.value);
      const difference = differs(
        "deal",
        law,
        values("after"),
        values("before"),
      );
      return difference ?? check(law, trace, field, expected);
    },
    calibrations:
      field === "error"
        ? actorFailure(law, "automatic")
        : calibration(
            law,
            field === "reset" ? "selecting" : "automatic",
            field,
            [],
          ),
  });
}

// --- The new seat -----------------------------------------------------------

// The host creates the lobby, then each step seats a new player or the host
// adds a bot. A photo, when sent, is the step's own, so a seat that showed
// another seat's photo, or none, differs.
const seats = fc.record({
  hostPhoto: fc.boolean(),
  steps: fc.array(fc.record({ bot: fc.boolean(), photo: fc.boolean() }), {
    minLength: 1,
    maxLength: 8,
  }),
});
type Seats = typeof seats extends fc.Arbitrary<infer T> ? T : never;
const seatCases: Record<string, Seats> = {
  photo: { hostPhoto: true, steps: [{ bot: false, photo: true }] },
  plain: { hostPhoto: false, steps: [{ bot: false, photo: false }] },
  bot: {
    hostPhoto: false,
    steps: [
      { bot: true, photo: true },
      { bot: false, photo: true },
      { bot: true, photo: false },
    ],
  },
};
const photo = (i: number, sent: boolean) =>
  sent ? `data:image/png;${i}` : null;
const crew = (i: number) => `Crew ${i}`;

// A seat as a phone receives it: the server sends the context as JSON, so a
// field left undefined does not arrive at all. Entries are sorted so the
// comparison does not depend on the order production writes them in.
const wire = (seat: object) =>
  Object.entries(JSON.parse(JSON.stringify(seat))).sort(([a], [b]) =>
    a < b ? -1 : 1,
  );

// The model: each new seat exactly as it joined, Online, and fresh, in the
// shape app/types.ts gives Player. A bot is Bot n after its ID bot-n, the
// first n no seat holds; this grammar never removes one, so n counts bots.
function newSeats({ hostPhoto, steps }: Seats) {
  let bots = 0;
  const seat = (
    id: string,
    name: string,
    photoUrl: string | null,
    isHost: boolean,
  ) =>
    wire({
      id,
      name,
      photoUrl,
      isHost,
      isOnline: true,
      isEliminated: false,
      isUnconvertible: false,
      notRole: null,
      hasTongue: true,
    });
  return [
    seat(id(0), crew(0), photo(0, hostPhoto), true),
    ...steps.map(({ bot, photo: sent }, step) => {
      const i = step + 1;
      if (!bot) return seat(id(i), crew(i), photo(i, sent), false);
      bots++;
      return seat(`bot-${bots}`, `Bot ${bots}`, null, false);
    }),
  ];
}

const seatLaw = "admission-seat";
oracleProperty<Seats, unknown[]>({
  id: seatLaw,
  owns: [
    "party/machine/gameMachine.ts#gameMachine",
    "party/machine/gameMachine.ts#createPlayer",
  ],
  law: {
    statement:
      "For every new seat, whether the player who creates the lobby, a player joining it, or a bot, the roster shows it exactly as it joined: its name and photo (a bot: Bot n and no photo), Online, hosting only when it created the lobby, in the game, convertible, tongue intact, and no flogging result.",
    authority: `Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-19: a new seat shows exactly as it joined, in the shape of Player in app/types.ts (notRole: Role | null, null until a flogging reveals one).`,
    limits:
      "Lobby only: a join after the start is refused (admission-late). Bots are never removed here, so a bot's number is a count; reuse of a freed number is the deal oracle's.",
  },
  histories: histories(seats, seatCases),
  reached: ({ hostPhoto, steps }) => [
    ...(hostPhoto || steps.some((s) => !s.bot && s.photo) ? ["photo"] : []),
    ...(steps.some((s) => !s.bot && !s.photo) ? ["plain"] : []),
    ...(steps.some((s) => s.bot) ? ["bot"] : []),
  ],
  model: newSeats,
  // The driver records the newest seat after each one is added.
  driver({ hostPhoto, steps }, observe) {
    const actor = createActor(gameMachine);
    actor.subscribe({ error: (error) => observe("error", String(error)) });
    try {
      actor.start();
      const newest = () => {
        const { players } = actor.getSnapshot().context;
        observe("seat", wire(players[players.length - 1]));
      };
      actor.send({
        type: "CREATE_LOBBY",
        code: "TEST",
        playerId: id(0),
        playerName: crew(0),
        playerPhoto: photo(0, hostPhoto),
      });
      newest();
      steps.forEach(({ bot, photo: sent }, step) => {
        const i = step + 1;
        actor.send(
          bot
            ? { type: "ADD_BOT", playerId: id(0) }
            : {
                type: "JOIN_LOBBY",
                playerId: id(i),
                playerName: crew(i),
                playerPhoto: photo(i, sent),
              },
        );
        newest();
      });
    } catch (error) {
      observe("error", String(error));
    } finally {
      actor.stop();
    }
  },
  check: (_, trace, expected) => check(seatLaw, trace, "seat", expected),
  calibrations: calibration(
    seatLaw,
    "photo",
    "seat",
    wire({ id: id(0), name: crew(0), isHost: true, isOnline: true }),
  ),
});
