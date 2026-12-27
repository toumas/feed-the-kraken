/**
 * This oracle owns where a player ends up who opens the lobby or the game
 * page and has no lobby: on the home page, never on a page that loads for good.
 *
 * ```ts
 * open("/en/game") // → the home page, when the phone is in no lobby
 * leave(); goBack() // → the home page
 * openOffline("/en/game") // → "Loading game...", and Cancel leads home
 * open("/en/lobby") // → "Lobby not found.", when the lobby is gone
 * ```
 *
 * Why are there two answers? A phone that remembers a lobby has something to
 * wait for, and its player may give up. A phone that remembers none waits for
 * nothing, and the page used to say it was loading all the same.
 *
 * For every lobby or game page opened without a lobby, the phone goes to the
 * home page. While it is still connecting to one, the player can always
 * cancel. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27.
 *
 * The model asks what the phone remembers, and whether the table can answer.
 * The driver opens either page, in English or Finnish, on a phone that never
 * had a lobby, left one, cancelled, or has a seat, with or without a network.
 * It reads the page, whether there is a Cancel, which it then presses, and
 * whether Back would return to a page without a lobby.
 *
 * Limits: a lobby that is gone is said to be, which the player closes. What
 * becomes of the seat after Cancel is the cancelled-join oracle's.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const LAW = "lost-pages";
const CODE = "AAAAAA";

// --- Histories --------------------------------------------------------------

interface History {
  page: "lobby" | "game";
  lng: "en" | "fi";
  /** What the phone did before. "gone" is a lobby that no longer exists. */
  had: "nothing" | "left" | "cancelled" | "seat" | "gone";
  up: boolean;
  /** The player presses Back, and the app itself is not loaded again. */
  stays: boolean;
}
const arbitrary: fc.Arbitrary<History> = fc.record({
  page: fc.constantFrom("lobby", "game"),
  lng: fc.constantFrom("en", "fi"),
  had: fc.constantFrom("nothing", "left", "cancelled", "seat", "gone"),
  up: fc.boolean(),
  stays: fc.boolean(),
});
const plain: History = {
  page: "game",
  lng: "en",
  had: "nothing",
  up: true,
  stays: false,
};
const cases: Record<string, History> = {
  "game, no lobby": plain,
  "lobby, no lobby": { ...plain, page: "lobby" },
  "no lobby, offline": { ...plain, up: false },
  "no lobby, Finnish": { ...plain, lng: "fi" },
  "left, then Back": { ...plain, had: "left", stays: true },
  "cancelled, then Back": { ...plain, had: "cancelled", stays: true },
  "game, connecting": { ...plain, had: "seat", up: false },
  "lobby, connecting": { ...plain, page: "lobby", had: "seat", up: false },
  seated: { ...plain, had: "seat" },
  gone: { ...plain, had: "gone" },
};
function reached({ page, lng, had, up, stays }: History) {
  if (had === "seat") return [up ? "seated" : `${page}, connecting`];
  if (had === "gone") return up ? ["gone"] : [`${page}, connecting`];
  return [
    `${page}, no lobby`,
    ...(up ? [] : ["no lobby, offline"]),
    ...(lng === "fi" ? ["no lobby, Finnish"] : []),
    ...(had !== "nothing" && stays ? [`${had}, then Back`] : []),
  ];
}

// --- Model ------------------------------------------------------------------

interface Look {
  page: string;
  cancel: boolean;
  /** Pages that Back goes through before the one the player came from. */
  behind: number;
}
function model({ page, lng, had, up }: History): Look[] {
  const home = { page: `/${lng}/`, cancel: false, behind: 0 };
  if (had !== "seat" && had !== "gone") return [home];
  // The table has them in its lobby, whichever page they opened.
  if (had === "seat" && up) {
    const behind = page === "lobby" ? 0 : 1;
    return [{ page: `/${lng}/lobby`, cancel: false, behind }];
  }
  return [{ page: `/${lng}/${page}`, cancel: true, behind: 0 }, home];
}

// --- Driver -----------------------------------------------------------------

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([CODE], observe, async () => {
    const cancel = h.lng === "fi" ? "Peruuta" : "Cancel";
    if (h.had === "gone") localStorage.setItem("kraken_lobby_code", "GONEXX");
    else if (h.had !== "nothing") {
      await phone.load(`/${h.lng}/identify?next=join&code=${CODE}`);
      if (h.had === "cancelled") await phone.drop();
      await phone.press(h.lng === "fi" ? "Tallenna profiili" : "Save Profile");
      await phone.pass(200);
      if (h.had === "cancelled") {
        await phone.press(cancel);
        await phone.back();
      }
      if (h.had === "left") {
        const seen = await phone.drawn(() =>
          phone.press(h.lng === "fi" ? "Jätä laiva" : "Abandon Ship"),
        );
        observe("flash", seen.includes(cancel));
      }
    }
    if (!h.up) await phone.drop();
    const before = window.history.length + 1;
    const path = `/${h.lng}/${h.page}`;
    // Someone in a lobby has no Back to press: the page is on the screen.
    if (h.stays && (h.had === "left" || h.had === "cancelled"))
      await phone.goTo(path);
    else await phone.load(path);
    await phone.pass(5000);
    const look = () => {
      const buttons = phone.shown("button").map((b) => b.textContent);
      observe("look", {
        page: window.location.pathname,
        cancel: buttons.includes(cancel),
        behind: window.history.length - before,
      });
      return buttons.includes(cancel);
    };
    if (!look()) return;
    await phone.press(cancel);
    look();
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Look[]>({
  id: LAW,
  owns: ["app/hooks/useLobbyPage.ts"],
  law: {
    statement:
      "For every lobby or game page opened without a lobby, the phone goes to the home page; while it is still connecting to one, the player can always cancel.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: a lobby or game page opened without a lobby goes to the home page, and a player can always cancel while the phone is connecting.",
    limits:
      "English and Finnish. A lobby that is gone is said to be, and the player closes that.",
  },
  histories: {
    arbitrary,
    runs: 40,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([name, value]) => ({
      name,
      enters: [name],
      build: () => value,
    })),
  },
  model,
  reached,
  driver,
  check: (h, trace, looks) => {
    const look = check(LAW, trace, "look", looks);
    // Who leaves waits for nothing, so they never see that the page loads.
    return look.kind === "pass"
      ? check(LAW, trace, "flash", h.had === "left" ? [false] : [])
      : look;
  },
  calibrations: calibration(LAW, "game, no lobby", "look", {
    page: "/en/game",
    cancel: false,
    behind: 0,
  }),
});
