/**
 * This oracle owns what a player reads who opens a link with an invalid ship
 * code: that the code is invalid, wherever they were before.
 *
 * ```ts
 * open("/en/identify?next=join&code=AB12"); save() // → "Invalid room code format."
 * // the same, by a player who sits in AAAAAA → the same, and AAAAAA as before
 * close() // → AAAAAA, or the home page for a player in no lobby
 * ```
 *
 * Who was not told? A player who had a lobby already. The page showed them
 * that one, as if it were the one they had asked for.
 *
 * For every link with an invalid code, the player is told so, even if they
 * are already in a lobby. Decision by Tuomas Ukkola (GitHub toumas),
 * 2026-12-27.
 *
 * The model is whether the code has six characters, and the lobby the player
 * had. The driver opens the link on the real pages as a player in no lobby,
 * in a lobby, in a voyage, or in a lobby that the phone cannot reach just
 * now, saves the profile, lets the network return, closes the notice, and
 * reads the screen each time.
 *
 * Limits: a code is invalid when it has not six characters, and a link
 * without a code asks for one. A voyage's ritual or role card may cover the
 * notice until it is closed; none is open here.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const { press, tell } = phone;
const LAW = "bad-links";
const MINE = "AAAAAA";

// --- Histories --------------------------------------------------------------

const FROM = [
  "nowhere",
  "a lobby",
  "a voyage",
  "a lobby out of reach",
] as const;
interface History {
  from: (typeof FROM)[number];
  code: string;
}
const arbitrary: fc.Arbitrary<History> = fc.record({
  from: fc.constantFrom(...FROM),
  code: fc.oneof(
    { weight: 1, arbitrary: fc.constant("BBBBBB") },
    {
      weight: 4,
      arbitrary: fc
        .string({
          unit: fc.constantFrom("A", "b", "7", "-", "ä"),
          minLength: 1,
          maxLength: 9,
        })
        .filter((code) => code.length !== 6),
    },
  ),
});
const cases: Record<string, History> = Object.fromEntries(
  FROM.flatMap((from): [string, History][] => [
    [`too short, from ${from}`, { from, code: "AA7bA" }],
    [`too long, from ${from}`, { from, code: "AA7bAA7" }],
    [`good, from ${from}`, { from, code: "BBBBBB" }],
  ]),
);

// --- Model ------------------------------------------------------------------

interface Look {
  told: boolean;
  lobby: string | null;
  /** How the connection does, and a way out while there is no lobby yet. */
  status: string | null;
  canCancel: boolean;
}
/** After saving, once the network is there, and after closing the notice. */
function looks({ from, code }: History): Look[] {
  const isBad = code.length !== 6;
  // What went wrong takes the place of the status until there is a lobby.
  const waiting = {
    told: isBad,
    lobby: null,
    status: isBad ? null : "Connection Status: error",
    canCancel: true,
  };
  const home = { told: false, lobby: null, status: null, canCancel: false };
  if (isBad && from === "nowhere") return [waiting, waiting, home];
  const there = {
    told: isBad,
    lobby: isBad ? MINE : code,
    // A voyage has no such line.
    status:
      isBad && from === "a voyage" ? null : "Connection Status: connected",
    canCancel: false,
  };
  return [
    from === "a lobby out of reach" ? waiting : there,
    there,
    { ...there, told: false },
  ];
}
const PAGES = { nowhere: "/en/", "a voyage": "/en/game" };
const pageAfter = ({ from, code }: History) =>
  (code.length !== 6 && PAGES[from as keyof typeof PAGES]) || "/en/lobby";

// --- Driver -----------------------------------------------------------------

function driver(h: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([MINE, "BBBBBB"], observe, async () => {
    if (h.from !== "nowhere") await phone.scan(MINE);
    if (h.from === "a voyage") {
      await tell(MINE, "p0", { type: "START_GAME" });
      await press("To the Voyage!").catch(() => {});
    }
    await phone.load(
      `/en/identify?next=join&code=${encodeURIComponent(h.code)}`,
    );
    if (h.from === "a lobby out of reach") {
      await phone.drop();
      await phone.load(window.location.pathname + window.location.search);
    }
    const errors = () =>
      phone
        .shown("p")
        .filter((p) => p.textContent === "Invalid room code format.");
    const look = () =>
      observe("look", {
        told: errors().length > 0,
        lobby: phone.mine().lobby?.code ?? null,
        status:
          phone.texts().find((t) => t.startsWith("Connection Status")) ?? null,
        canCancel: phone
          .shown("button")
          .some((b) => b.textContent === "Cancel"),
      });
    await press("Save Profile");
    await phone.pass(200);
    look();
    await phone.back();
    look();
    const close = errors()[0]?.parentElement?.querySelector("button");
    if (close) await phone.tap(close);
    look();
    observe("page", window.location.pathname);
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, { looks: Look[]; page: string }>({
  id: LAW,
  owns: ["app/components/ConnectingView.tsx", "app/components/Notices.tsx"],
  law: {
    statement:
      "For every link with an invalid code, the player is told so, even if they are already in a lobby.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-27: a player who opens a link with an invalid code is told so, even if they are already in a lobby.",
    limits:
      "A code is invalid when it has not six characters. No ritual or role card covers the screen.",
  },
  histories: {
    arbitrary,
    runs: 30,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([name, value]) => ({
      name,
      enters: [name],
      build: () => value,
    })),
  },
  model: (h) => ({ looks: looks(h), page: pageAfter(h) }),
  reached: ({ from, code }) => [
    `${code.length === 6 ? "good" : code.length < 6 ? "too short" : "too long"}, from ${from}`,
  ],
  driver,
  check: (_, trace, expected) => {
    const said = check(LAW, trace, "look", expected.looks);
    return said.kind === "pass"
      ? check(LAW, trace, "page", [expected.page])
      : said;
  },
  calibrations: calibration(LAW, "too short, from a lobby", "look", {
    told: false,
    lobby: MINE,
    status: "Connection Status: connected",
    canCancel: false,
  }),
});
