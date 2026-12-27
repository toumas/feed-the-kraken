/**
 * This oracle owns what the table does with a message whose shape no page of
 * the app sends: a name that is not text or is longer than the name field
 * takes, and a confirmation of a role that nobody has picked.
 *
 * ```ts
 * admit(identity, wire, { type: "JOIN_LOBBY", playerName: { a: 1 }, … }) // → { kind: "drop" }
 * admit(identity, wire, { type: "UPDATE_PROFILE", name: 7, … }) // → { kind: "drop" }
 * admit(identity, wire, { type: "UPDATE_PROFILE", name: "Z".repeat(21), … }) // → { kind: "drop" }
 * send({ type: "CONFIRM_ROLE", playerId: "p1" }) // → nothing changes before p1 picks
 * ```
 *
 * Why not let the sender live with it? A name is drawn on every phone, and a
 * page cannot draw an object, so one bad name took the game from everybody. A
 * name of a thousand letters fills everybody's screen.
 * And a confirmation without a pick locked its player out of picking, so the
 * whole table waited.
 *
 * For every message a phone sends, a name that isn't text or a confirmation
 * without a pick changes nothing. For every name longer than 20 characters
 * that a phone sends, nothing changes; the name field counts them as
 * JavaScript does, so an emoji is two. Decisions by Tuomas Ukkola (GitHub
 * toumas), 2026-12-26.
 *
 * The model answers whether the message is one the table takes, and then
 * names what it changes. The driver sends it to the real server from a new
 * phone or one with a seat, in the lobby or as roles are picked, and compares
 * the whole table before and after. A refused join must not claim the seat
 * either, so the ID's owner then joins with their own secret.
 *
 * Limits: any text of up to 20 characters is a name, the empty one too.
 * Photos are not judged.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check, histories } from "./parts";
import * as phone from "./phone";

const CODE = "AAAAAA";
const LAW = "message-shapes";

// --- Histories --------------------------------------------------------------

const NAMES = {
  text: "Zoe",
  empty: "",
  longest: "Z".repeat(20),
  "too-long": "Z".repeat(21),
  // Ten squids are twenty characters, and eleven are too many.
  squids: "🦑".repeat(10),
  "too-many-squids": "🦑".repeat(11),
  endless: "Z".repeat(5000),
  number: 7,
  truth: true,
  nothing: null,
  missing: undefined,
  list: ["Zoe"],
  object: { a: 1 },
} as const;
type Name = keyof typeof NAMES;
const names = Object.keys(NAMES) as Name[];
const SENDS = ["create", "join", "rejoin", "profile"] as const;
type Send = (typeof SENDS)[number];
const PICKS = ["none", "picked", "confirmed", "cleared"] as const;
type Pick = (typeof PICKS)[number];
type History = `${Send} ${Name}` | `confirm ${Pick}`;

const arbitrary = fc.constantFrom<History>(
  ...SENDS.flatMap((send) => names.map((name): History => `${send} ${name}`)),
  ...PICKS.map((pick): History => `confirm ${pick}`),
);
const cases = Object.fromEntries(
  [
    ...SENDS.flatMap((send) => names.map((name): History => `${send} ${name}`)),
    ...PICKS.map((pick): History => `confirm ${pick}`),
  ].map((history) => [history, history]),
);

// --- Model ------------------------------------------------------------------

interface Outcome {
  /** What the message changes at the table. */
  changes: "nothing" | "p9 joins" | `p4 is "${string}"` | "confirmed";
  /** Whether the ID a new phone tried is still free for its owner. */
  free: boolean | null;
}
function model(history: History): Outcome {
  const [send, how] = history.split(" ") as [Send | "confirm", string];
  const name = NAMES[how as Name];
  const isName = typeof name === "string" && name.length <= 20;
  switch (send) {
    case "confirm":
      return {
        changes: how === "picked" ? "confirmed" : "nothing",
        free: null,
      };
    // The room has its lobby already, so nobody creates another there.
    case "create":
      return { changes: "nothing", free: !isName };
    case "join":
      return { changes: isName ? "p9 joins" : "nothing", free: !isName };
    // A return keeps the name the seat has.
    case "rejoin":
      return { changes: "nothing", free: null };
    case "profile":
      return {
        changes: isName ? `p4 is "${name}"` : "nothing",
        free: null,
      };
  }
}

// --- Driver -----------------------------------------------------------------

async function driver(
  history: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const [send, how] = history.split(" ") as [Send | "confirm", string];
  await phone.withPhone([CODE], observe, async () => {
    const table = () => {
      const { value, context } = phone.at(CODE);
      return JSON.stringify([value, context]);
    };
    const { tell, enter } = phone;
    if (send === "confirm") {
      const pick = (id: string, role: string) =>
        tell(CODE, id, { type: "SELECT_ROLE", role });
      const confirm = (id: string) => tell(CODE, id, { type: "CONFIRM_ROLE" });
      await tell(CODE, "p0", {
        type: "SET_ROLE_DISTRIBUTION_MODE",
        mode: "manual",
      });
      await tell(CODE, "p0", { type: "START_GAME" });
      if (how !== "none") await pick("p4", "SAILOR");
      if (how === "confirmed") await confirm("p4");
      // Five Sailors fit no counts, so everybody picks again.
      if (how === "cleared")
        for (const id of ["p4", "p0", "p1", "p2", "p3"]) {
          await pick(id, "SAILOR");
          await confirm(id);
        }
    }
    const name = NAMES[how as Name];
    const message: Record<typeof send, [string, phone.Message]> = {
      create: ["p9", { ...enter("CREATE_LOBBY", "p9", ""), playerName: name }],
      join: ["p9", { ...enter("JOIN_LOBBY", "p9", ""), playerName: name }],
      rejoin: ["p4", { ...enter("JOIN_LOBBY", "p4", ""), playerName: name }],
      profile: ["p4", { type: "UPDATE_PROFILE", name, photoUrl: "data:photo" }],
      confirm: ["p4", { type: "CONFIRM_ROLE" }],
    };
    const before = table();
    await tell(CODE, ...message[send]);
    const { players, roleSelectionStatus } = phone.at(CODE).context;
    const seat = players.find((p) => p.id === (send === "join" ? "p9" : "p4"));
    const changes =
      table() === before
        ? "nothing"
        : send === "join"
          ? seat && "p9 joins"
          : send === "profile"
            ? `p4 is "${seat?.name}"`
            : roleSelectionStatus?.selections.p4?.confirmed && "confirmed";
    let free: boolean | null = null;
    if (send === "create" || send === "join") {
      // p9's owner, on a phone of their own.
      await tell(CODE, "p9-owner", {
        ...enter("JOIN_LOBBY", "p9", "Pia"),
        secret: "the owner's",
      });
      free = phone.at(CODE).context.players.some((p) => p.name === "Pia");
    }
    observe("outcome", { changes, free });
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Outcome>({
  id: LAW,
  owns: [
    "party/identity.ts#admit",
    "party/identity.ts#isName",
    "party/machine/gameMachine.ts#confirmPick",
  ],
  law: {
    statement:
      "For every message a phone sends, a name that isn't text or is longer than 20 characters, or a confirmation without a pick, changes nothing.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: a name that isn't text or a confirmation without a pick changes nothing; for every name longer than 20 characters that a phone sends, nothing changes. app/components/ProfileEditor.tsx: the name field takes 20.",
    limits:
      "Any text of up to 20 characters is a name, the empty one too. Photos are not judged.",
  },
  histories: histories(arbitrary, cases),
  model,
  reached: (history) => [history],
  driver,
  check: (_, trace, expected) => check(LAW, trace, "outcome", [expected]),
  calibrations: calibration(LAW, "join object", "outcome", {
    changes: "p9 joins",
    free: false,
  }),
});
