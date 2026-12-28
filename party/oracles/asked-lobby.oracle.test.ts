/**
 * This oracle owns what a player asks for on the profile page, a lobby of
 * their own or a seat in another's: they get it, under the name and photo
 * they saved, whatever the network does meanwhile.
 *
 * ```ts
 * save("Nora", { next: "create" }); lose(); comeBack() // → Nora hosts that lobby
 * save("Nora", { next: "create" }); reloadOffline(); comeBack() // → the same
 * save("Nora", { next: "join", code: "AAAAAA" }); lose(); comeBack() // → the table shows Nora
 * // the same, by a player who sits in AAAAAA as Mia already → the table shows Nora
 * ```
 *
 * What can go wrong, when the phone connects again by itself? It then asks
 * for the seat it had. A lobby whose create was lost has no such seat, so its
 * host was told "Lobby not found." And whoever has a seat already keeps the
 * name on it, so one saved without a network stayed on their phone alone.
 *
 * For every lobby a player creates, the phone keeps trying until that player
 * hosts it or cancels, also if the connection drops or the page is loaded
 * again. For every name and photo a player saves while joining a lobby, the
 * table shows them once the phone is in, also if the player already had a
 * seat or was offline. Decisions by Tuomas Ukkola (GitHub toumas), 2026-12-27.
 * That is asked once: a phone that comes back by itself later leaves the name
 * at the table alone, as party/machine/gameMachine.ts, addPlayer, says: "the
 * player's own again, whose profile only UPDATE_PROFILE changes".
 *
 * The model is what the player asked for: no trouble with the network changes
 * it. The driver fills in the profile page, with or without a network, and
 * then cuts the connection at any millisecond, which loses what is on its way
 * to the server, lets it return, and loads the page again. It looks for an
 * error after each trouble, and at the end, with a network, at the lobby the
 * phone shows and at the real server's table. Then the player changes their
 * name in another tab, and the phone loses its connection once more.
 *
 * Limits: the lobby is not on a voyage, where names are fixed, and nobody
 * removes the player. What Cancel does is the cancelled-join oracle's. The
 * photo is one the phone has, not one just taken.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { ME, press } = phone;
const CODE = "AAAAAA";
/** The name the player takes in another tab, once this phone is in. */
const LATER = "Zoe";
const by = "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: ";

// --- Histories --------------------------------------------------------------

/** The connection is cut so many milliseconds later, returns, or stays. */
type Trouble = number | "back" | "reload";
interface History {
  /** The player sits in AAAAAA already, as Mia. */
  seated: boolean;
  /** Whether the phone has a network as the player saves. */
  up: boolean;
  name: string;
  photo: string;
  troubles: Trouble[];
}
const arbitrary: fc.Arbitrary<History> = fc.record({
  seated: fc.boolean(),
  up: fc.boolean(),
  name: fc.constantFrom(
    phone.MY_NAME,
    "Nora",
    "Ångström | $t(x)",
    "M".repeat(20),
  ),
  photo: fc.constantFrom("data:image/photo", "data:image/new"),
  troubles: fc.array(
    fc.oneof(
      // A request leaves after 10 ms, arrives after 15, and is answered at 20.
      { weight: 3, arbitrary: fc.integer({ min: 0, max: 25 }) },
      { weight: 1, arbitrary: fc.constantFrom("back", "reload") },
    ),
    { maxLength: 5 },
  ) as fc.Arbitrary<Trouble[]>,
});
const plain: History = {
  seated: false,
  up: true,
  name: "Nora",
  photo: "data:image/new",
  troubles: [],
};
const cases: Record<string, History> = {
  "no trouble": plain,
  "request lost": { ...plain, troubles: [12] },
  "answer lost": { ...plain, troubles: [17] },
  "saved offline": { ...plain, up: false },
  "saved offline, then reloaded": { ...plain, up: false, troubles: ["reload"] },
  "lost twice": { ...plain, troubles: [12, "back", 12] },
  "seated, saved offline": { ...plain, seated: true, up: false },
  "seated, saved offline, then reloaded": {
    ...plain,
    seated: true,
    up: false,
    troubles: ["reload"],
  },
  // The phone is back and sees the old name; the new one is lost again.
  "seated, lost on return": {
    ...plain,
    seated: true,
    up: false,
    troubles: ["back", 2],
  },
  "seated, request lost": { ...plain, seated: true, troubles: [12] },
};
function reached({ seated, up, name, photo, troubles }: History) {
  const isNew = name !== phone.MY_NAME && photo !== "data:image/photo";
  const [first, ...rest] = troubles;
  const isLost = up && typeof first === "number" && first >= 10 && first < 15;
  const states = [
    !troubles.length && up && "no trouble",
    isLost && "request lost",
    up &&
      typeof first === "number" &&
      first >= 15 &&
      first < 20 &&
      "answer lost",
    !up && "saved offline",
    !up && first === "reload" && "saved offline, then reloaded",
    isLost && rest[0] === "back" && typeof rest[1] === "number" && "lost twice",
    ...(seated && isNew
      ? [
          !up && "seated, saved offline",
          !up && first === "reload" && "seated, saved offline, then reloaded",
          !up &&
            first === "back" &&
            typeof rest[0] === "number" &&
            rest[0] < 5 &&
            "seated, lost on return",
          isLost && "seated, request lost",
        ]
      : []),
  ];
  return states.filter((state) => state !== false);
}

// --- Model ------------------------------------------------------------------

interface Look {
  /** Whether the phone is in the lobby it asked for, and is its host. */
  inside: boolean;
  host: boolean;
  /** An error was on the screen at some time. */
  error: boolean;
  name: string;
  photo: string;
}
const model =
  (host: boolean) =>
  ({ name, photo }: History): Look[] => {
    const look = { inside: true, host, error: false, name, photo };
    return [look, { ...look, name: LATER }];
  };

// --- Driver -----------------------------------------------------------------

const ERRORS = /not found|removed|invalid|already/i;
const driver =
  (next: "create" | "join") =>
  (h: History, observe: (c: string, v: unknown) => void) =>
    phone.withPhone([CODE], observe, async () => {
      if (h.seated) await phone.scan(CODE);
      localStorage.setItem("kraken_player_photo", h.photo);
      await phone.load(
        `/en/identify?next=${next === "create" ? next : `join&code=${CODE}`}`,
      );
      if (!h.up) await phone.drop();
      await phone.type("#display-name", h.name);
      await press("Save Profile", undefined, 0);
      const asked = localStorage.getItem("kraken_lobby_code") as string;
      let error = false;
      const look = () => {
        error ||= phone.texts().some((text) => ERRORS.test(text));
      };
      for (const trouble of h.troubles) {
        if (trouble === "back") await phone.reach();
        else if (trouble === "reload") await phone.load("/en/lobby");
        else {
          await phone.pass(trouble);
          await phone.cut();
        }
        look();
      }
      const arrive = async () => {
        await phone.back();
        look();
        const lobby = phone.mine().lobby;
        const seat = phone.at(asked).context.players.find((p) => p.id === ME);
        observe("lobby", {
          inside:
            lobby?.code === asked && window.location.pathname === "/en/lobby",
          host: seat?.isHost ?? false,
          error,
          name: seat?.name,
          photo: seat?.photoUrl,
        });
      };
      await arrive();
      await phone.tell(asked, ME, phone.enter("JOIN_LOBBY", ME, LATER));
      await phone.tell(asked, ME, {
        type: "UPDATE_PROFILE",
        name: LATER,
        photoUrl: h.photo,
      });
      await phone.cut();
      await arrive();
    });

// --- Laws -------------------------------------------------------------------

const histories = {
  arbitrary,
  runs: 25,
  fixedSeeds: [1212],
  bases: 1,
  states: Object.keys(cases),
  constructed: Object.entries(cases).map(([name, value]) => ({
    name,
    enters: [name],
    build: () => value,
  })),
};

oracleProperty<History, Look[]>({
  id: "created-lobby",
  owns: ["app/context/seat.ts"],
  law: {
    statement:
      "For every lobby a player creates, the phone keeps trying until that player hosts it or cancels, also if the connection drops or the page is loaded again.",
    authority: `${by}the phone keeps trying to create a lobby until its player hosts it or cancels.`,
    limits:
      "One tab until the player is in, and no voyage in the new lobby before its host is in.",
  },
  histories,
  model: model(true),
  reached,
  driver: driver("create"),
  check: (_, trace, looks) => check("created-lobby", trace, "lobby", looks),
  calibrations: calibration("created-lobby", "request lost", "lobby", {
    inside: false,
    host: false,
    error: true,
    name: undefined,
    photo: undefined,
  }),
});

oracleProperty<History, Look[]>({
  id: "saved-profile",
  owns: ["app/context/seat.ts"],
  law: {
    statement:
      "For every name and photo a player saves while joining a lobby, the table shows them once the phone is in, also if the player already had a seat or was offline.",
    authority: `${by}the table shows the name and photo a player saved while joining, once the phone is in.`,
    limits:
      "One tab until the player is in. The lobby is not on a voyage, and nobody removes the player.",
  },
  histories,
  model: model(false),
  reached,
  driver: driver("join"),
  check: (_, trace, looks) => check("saved-profile", trace, "lobby", looks),
  calibrations: calibration("saved-profile", "seated, saved offline", "lobby", {
    inside: true,
    host: false,
    error: false,
    name: phone.MY_NAME,
    photo: "data:image/new",
  }),
});
