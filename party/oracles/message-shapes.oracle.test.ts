/**
 * This oracle owns what the table does with a message whose shape no page of
 * the app sends: a name that is not text or is longer than the name field
 * takes, a photo that is no picture or a huge one, a claim of a role that the
 * Cult Cabin Search does not have, and a confirmation of a role that nobody
 * has picked.
 *
 * ```ts
 * admit(identity, wire, { type: "JOIN_LOBBY", playerName: { a: 1 }, … }) // → { kind: "drop" }
 * admit(identity, wire, { type: "UPDATE_PROFILE", name: 7, … }) // → { kind: "drop" }
 * admit(identity, wire, { type: "UPDATE_PROFILE", name: "Z".repeat(21), … }) // → { kind: "drop" }
 * admit(identity, wire, { type: "UPDATE_PROFILE", photoUrl: { src: 1 }, … }) // → { kind: "drop" }
 * admit(identity, wire, { type: "CLAIM_CULT_CABIN_SEARCH_ROLE", role: 7 }) // → { kind: "drop" }
 * send({ type: "CONFIRM_ROLE", playerId: "p1" }) // → nothing changes before p1 picks
 * ```
 *
 * Why not let the sender live with it? A name is drawn on every phone, and a
 * page cannot draw an object, so one bad name took the game from everybody. A
 * name of a thousand letters fills everybody's screen.
 * A photo that is an object, or a role that is a number, did the same.
 * And a confirmation without a pick locked its player out of picking, so the
 * whole table waited.
 *
 * For every message a phone sends, a name that isn't text or a confirmation
 * without a pick changes nothing. For every name longer than 20 characters
 * that a phone sends, nothing changes; the name field counts them as
 * JavaScript does, so an emoji is two. For every photo a phone sends, the
 * server accepts only a picture of at most 200,000 characters, or no photo.
 * For every role claimed in the Cult Cabin Search, only Captain, Navigator,
 * Lieutenant and Crew count. Decisions by Tuomas Ukkola (GitHub toumas),
 * 2026-12-26 and 2026-12-28.
 *
 * The model answers whether the message is one the table takes, and then
 * names what it changes. The driver sends it to the real server from a new
 * phone or one with a seat, in the lobby or as roles are picked, and compares
 * the whole table before and after. A refused join must not claim the seat
 * either, so the ID's owner then joins with their own secret.
 *
 * Limits: any text of up to 20 characters is a name, the empty one too.
 * A picture is an address that begins with data:image/, whatever follows, and
 * a message without a photo says there is none.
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
const picture = (length: number) => "data:image/jpeg,".padEnd(length, "/");
const PHOTOS = {
  camera: "data:image/jpeg;base64,/9j/4AAQ",
  none: null,
  absent: undefined,
  largest: picture(200_000),
  "too-large": picture(200_001),
  blank: "",
  word: "hello",
  elsewhere: "https://example.com/data:image/a.png",
  page: "data:text/html,hello",
  digits: 7,
  yes: true,
  pictures: ["data:image/png,"],
  thing: { a: 1 },
  imported: { src: "data:image/png,", height: 1, width: 1 },
} as const;
type Photo = keyof typeof PHOTOS;
const photos = Object.keys(PHOTOS) as Photo[];
const ROLES = {
  CAPTAIN: "CAPTAIN",
  NAVIGATOR: "NAVIGATOR",
  LIEUTENANT: "LIEUTENANT",
  CREW: "CREW",
  small: "crew",
  empty: "",
  word: "COOK",
  inherited: "constructor",
  number: 0,
  nothing: null,
  missing: undefined,
  list: ["CREW"],
  object: {},
} as const;
type Role = keyof typeof ROLES;
const roles = Object.keys(ROLES) as Role[];
const SENDS = ["create", "join", "rejoin", "profile"] as const;
type Send = (typeof SENDS)[number];
const PICKS = ["none", "picked", "confirmed", "cleared"] as const;
type Pick = (typeof PICKS)[number];
type History =
  | `${Send} ${Name}`
  | `${Send}-photo ${Photo}`
  | `claim ${Role}`
  | `confirm ${Pick}`;
const all: History[] = [
  ...SENDS.flatMap((send) => names.map((name): History => `${send} ${name}`)),
  ...SENDS.flatMap((send) => photos.map((p): History => `${send}-photo ${p}`)),
  ...roles.map((role): History => `claim ${role}`),
  ...PICKS.map((pick): History => `confirm ${pick}`),
];

const arbitrary = fc.constantFrom(...all);
const cases = Object.fromEntries(all.map((history) => [history, history]));

// --- Model ------------------------------------------------------------------

interface Outcome {
  /** What the message changes at the table. */
  changes: "nothing" | "confirmed" | `p9 joins ${string}` | `p4 ${string}`;
  /** Whether the ID a new phone tried is still free for its owner. */
  free: boolean | null;
}
/** What the message says, and whether the table takes it. */
function read(history: History) {
  const [what, how] = history.split(" ") as [string, string];
  const [send, isPhoto] = what.split("-") as [
    Send | "claim" | "confirm",
    string?,
  ];
  const name = isPhoto ? "Zoe" : NAMES[how as Name];
  const photo = isPhoto ? PHOTOS[how as Photo] : "data:image/new";
  const isName = typeof name === "string" && name.length <= 20;
  const isPicture =
    typeof photo === "string" &&
    /^data:image\//.test(photo) &&
    photo.length <= 200_000;
  const isProfile = isName && (isPicture || photo == null);
  return { send, how, name, photo, isProfile };
}
const as = (name: unknown, photo: unknown) =>
  `as "${name}" with ${JSON.stringify(photo ?? null)}`;
function model(history: History): Outcome {
  const { send, how, name, photo, isProfile } = read(history);
  switch (send) {
    case "confirm":
      return {
        changes: how === "picked" ? "confirmed" : "nothing",
        free: null,
      };
    case "claim": {
      const isRole = ["CAPTAIN", "NAVIGATOR", "LIEUTENANT", "CREW"].some(
        (role) => role === ROLES[how as Role],
      );
      return { changes: isRole ? `p4 claims ${how}` : "nothing", free: null };
    }
    // The room has its lobby already, so nobody creates another there.
    case "create":
      return { changes: "nothing", free: !isProfile };
    case "join":
      return {
        changes: isProfile ? `p9 joins ${as(name, photo)}` : "nothing",
        free: !isProfile,
      };
    // A return keeps the name and photo the seat has.
    case "rejoin":
      return { changes: "nothing", free: null };
    case "profile":
      return {
        changes: isProfile ? `p4 is ${as(name, photo)}` : "nothing",
        free: null,
      };
  }
}

// --- Driver -----------------------------------------------------------------

async function driver(
  history: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const { send, how, name, photo } = read(history);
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
    if (send === "claim") {
      await tell(CODE, "p0", { type: "START_GAME" });
      await tell(CODE, "p1", { type: "START_CULT_CABIN_SEARCH" });
    }
    const profile = { playerName: name, playerPhoto: photo };
    const message: Record<typeof send, [string, phone.Message]> = {
      create: ["p9", { ...enter("CREATE_LOBBY", "p9", ""), ...profile }],
      join: ["p9", { ...enter("JOIN_LOBBY", "p9", ""), ...profile }],
      rejoin: ["p4", { ...enter("JOIN_LOBBY", "p4", ""), ...profile }],
      profile: ["p4", { type: "UPDATE_PROFILE", name, photoUrl: photo }],
      claim: [
        "p4",
        { type: "CLAIM_CULT_CABIN_SEARCH_ROLE", role: ROLES[how as Role] },
      ],
      confirm: ["p4", { type: "CONFIRM_ROLE" }],
    };
    const before = table();
    await tell(CODE, ...message[send]);
    const { players, roleSelectionStatus, cabinSearchStatus } =
      phone.at(CODE).context;
    const seat = players.find((p) => p.id === (send === "join" ? "p9" : "p4"));
    const profileNow = as(seat?.name, seat?.photoUrl);
    const says = {
      create: "a lobby",
      join: seat && `p9 joins ${profileNow}`,
      rejoin: `p4 is ${profileNow}`,
      profile: `p4 is ${profileNow}`,
      claim: `p4 claims ${cabinSearchStatus?.claims.p4}`,
      confirm: roleSelectionStatus?.selections.p4?.confirmed && "confirmed",
    };
    const changes = table() === before ? "nothing" : says[send];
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
    "party/identity.ts#isPhoto",
    "party/identity.ts#isCabinRole",
    "party/machine/gameMachine.ts#confirmPick",
  ],
  law: {
    statement:
      "For every message a phone sends, a name that isn't text or is longer than 20 characters, a photo that isn't a picture of at most 200,000 characters, a claim of a role other than Captain, Navigator, Lieutenant or Crew, or a confirmation without a pick, changes nothing.",
    authority:
      "Decisions by Tuomas Ukkola (GitHub toumas). 2026-12-26: a name that isn't text or a confirmation without a pick changes nothing; for every name longer than 20 characters that a phone sends, nothing changes. app/components/ProfileEditor.tsx: the name field takes 20. 2026-12-28: for every photo a phone sends, the server accepts only a picture of at most 200,000 characters, or no photo; for every role claimed in the Cult Cabin Search, only Captain, Navigator, Lieutenant and Crew count.",
    limits:
      "Any text of up to 20 characters is a name, the empty one too. A picture is an address that begins with data:image/, whatever follows; a message without a photo says there is none.",
  },
  histories: histories(arbitrary, cases),
  model,
  reached: (history) => [history],
  driver,
  check: (_, trace, expected) => check(LAW, trace, "outcome", [expected]),
  calibrations: calibration(LAW, "join object", "outcome", {
    changes: `p9 joins ${as({ a: 1 }, "data:image/new")}`,
    free: false,
  }),
});
