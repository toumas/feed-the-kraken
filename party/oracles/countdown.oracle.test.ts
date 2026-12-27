/**
 * This oracle owns the countdown on the three quiz screens, the Cult's
 * Conversion, Cabin Search and Guns Stash, checked on the clock each screen
 * shows. It owns app/hooks/useCountdown.ts, which the screens share.
 *
 * ```ts
 * <ConversionView /> // → "5s" when the quiz ends in 5 seconds, from the first moment
 * <CultCabinSearchView /> // → "0:05" at the same moment, and "0:04" a second later
 * ```
 *
 * What does a phone show that reloads with five seconds left? Its screen
 * mounts anew and knows nothing of the 25 seconds that passed, so a clock
 * that starts from the quiz's length says 30. The end time the server sent
 * is all it needs. A screen that was open before the quiz has the opposite
 * trap: the time it opened is long gone when the quiz starts.
 *
 * Two parts decide the clock. The end is the moment the quiz ends, the same
 * for every phone. The left is the time from now until the end.
 *
 * For every quiz screen, role and moment while the quiz runs, the clock
 * shows the time left in whole seconds, rounded up, and zero from the end
 * on. Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-22: the
 * countdown is right as soon as the screen opens. For every such moment, the
 * phone keeps one timer while time is left, and none once the quiz has ended
 * or the screen has closed. Decision by Tuomas Ukkola (GitHub tuk-solita),
 * 2026-12-22: the countdown stops its timer when the quiz ends or its screen
 * closes.
 *
 * The model subtracts: the left when the screen first shows the quiz, less
 * the time that passed. The histories vary the screen, the Cult Leader's
 * version or another player's, the milliseconds left, whether the screen was
 * open while the table was getting ready and for how long, and the waits
 * between looks at the clock, which rarely fall on a whole second. The
 * driver mounts the real screen on a fake clock, reads its text and counts
 * the timers waiting on that clock, then closes the screen and counts again.
 *
 * Limits: the screens are told the table's time, which the table-clock oracle
 * owns, and the phone's timers run on time; a browser slows the timers of a tab
 * in the background.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { act, cleanup, render } from "@testing-library/react";
import * as fc from "fast-check";
import { createElement } from "react";
import { vi } from "vitest";
import { ConversionView } from "../../app/components/views/ConversionView";
import { CultCabinSearchView } from "../../app/components/views/CultCabinSearchView";
import { CultGunsStashView } from "../../app/components/views/CultGunsStashView";
import { calibration, histories } from "./voyage";

// The game as the phone's screens read it.
const phone = vi.hoisted(() => ({
  lobby: {} as object,
  myRole: "SAILOR",
  clockStart: 0,
}));
vi.mock("../../app/context/GameContext", () => ({
  useGame: () => ({ ...phone, myPlayerId: "p1", submitConversionAction() {} }),
}));
vi.mock("../../app/i18n/client", () => ({
  useT: () => ({ t: (key: string) => key }),
}));

// --- Histories --------------------------------------------------------------

const SCREENS = ["conversion", "search", "guns"] as const;
const arbitrary = fc.record({
  screen: fc.constantFrom(...SCREENS),
  leads: fc.boolean(),
  left: fc.integer({ min: 1, max: 30_000 }),
  // How long the screen was open before the quiz; null for a reload.
  waited: fc.option(fc.integer({ min: 1, max: 60_000 }), { nil: null }),
  looks: fc.array(fc.integer({ min: 1, max: 4000 }), { maxLength: 8 }),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;
const at: History = {
  screen: "conversion",
  leads: false,
  left: 5000,
  waited: null,
  looks: [1000],
};
const cases: Record<string, History> = {
  reload: at,
  "reload search": { ...at, screen: "search" },
  "reload guns": { ...at, screen: "guns" },
  leader: { ...at, leads: true, left: 12_000 },
  opened: { ...at, screen: "search", left: 30_000, waited: 20_000 },
  // Looks just before, on and just after a change of the second.
  between: { ...at, left: 4400, looks: [399, 1, 1, 999, 1000] },
  over: { ...at, screen: "guns", left: 1500, looks: [1499, 1, 3000] },
};

// --- Model ------------------------------------------------------------------

type Expected = { clock: number[]; timers: number[] };
function model({ left, looks }: History): Expected {
  let rest = left;
  const rests = [
    rest,
    ...looks.map((wait) => {
      rest -= wait;
      return rest;
    }),
  ];
  return {
    clock: rests.map((ms) => Math.max(0, Math.ceil(ms / 1000))),
    // The last count is taken with the screen closed.
    timers: [...rests.map((ms) => (ms > 0 ? 1 : 0)), 0],
  };
}

function reached(h: History) {
  const out: string[] = [];
  if (h.waited === null)
    out.push(h.screen === "conversion" ? "reload" : `reload ${h.screen}`);
  else out.push("opened");
  if (h.leads) out.push("leader");
  let rest = h.left;
  for (const wait of h.looks) {
    rest -= wait;
    if (rest <= 0) out.push("over");
    else if (rest % 1000) out.push("between");
  }
  return [...new Set(out)];
}

// --- Driver -----------------------------------------------------------------

const VIEWS = {
  conversion: ConversionView,
  search: CultCabinSearchView,
  guns: CultGunsStashView,
};
// The lobby as the server sends it: while the table is getting ready, when
// there is no end yet, and while the quiz runs.
function lobby(screen: History["screen"], end: number | null) {
  const quiz = { playerQuestions: { p1: 0 }, playerAnswers: {} };
  const running = end !== null;
  const status = {
    conversion: {
      conversionStatus: {
        initiatorId: "p1",
        responses: {},
        state: running ? "ACTIVE" : "PENDING",
        round: running
          ? {
              ...quiz,
              startTime: end - 30_000,
              duration: 30_000,
              endTime: end,
              leaderChoice: null,
            }
          : undefined,
      },
    },
    search: {
      cabinSearchStatus: {
        claims: { p1: "CREW" },
        state: running ? "ACTIVE" : "SETUP",
        ...(running && { ...quiz, endTime: end }),
      },
    },
    guns: {
      gunsStashStatus: {
        readyPlayers: [],
        state: running ? "DISTRIBUTION" : "WAITING_FOR_PLAYERS",
        ...(running && { ...quiz, endTime: end }),
      },
    },
  }[screen];
  return { players: [], assignments: {}, ...status };
}

function driver(h: History, observe: (c: string, v: unknown) => void) {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  phone.clockStart = Date.now() - performance.now();
  phone.myRole = h.leads ? "CULT_LEADER" : "SAILOR";
  const screen = () => createElement(VIEWS[h.screen], { onDismiss() {} });
  const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  try {
    let view: ReturnType<typeof render> | null = null;
    if (h.waited !== null) {
      phone.lobby = lobby(h.screen, null);
      view = render(screen());
      pass(h.waited);
    }
    phone.lobby = lobby(h.screen, Date.now() + h.left);
    if (view) view.rerender(screen());
    else view = render(screen());
    const { container } = view;
    // "0:05" or "5s", alone in its own element.
    const look = () => {
      const clocks = [...container.querySelectorAll("span")]
        .map((x) => /^(?:(\d+):(\d\d)|(\d+)s)$/.exec(x.textContent ?? ""))
        .filter((x) => x !== null);
      observe(
        "clock",
        clocks.map(([, m, s, all]) => (all ? +all : +m * 60 + +s)),
      );
      observe("timers", vi.getTimerCount());
    };
    look();
    for (const wait of h.looks) {
      pass(wait);
      look();
    }
    view.unmount();
    observe("timers", vi.getTimerCount());
  } catch (error) {
    observe("error", String(error));
  } finally {
    cleanup();
    vi.useRealTimers();
  }
}

// --- Laws -------------------------------------------------------------------

const decision = "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-22: ";
for (const [law, at, statement, authority, wrong] of [
  [
    "countdown",
    "clock",
    "For every quiz screen, role and moment while the quiz runs, the clock shows the time left in whole seconds, rounded up, and zero from the end on.",
    `${decision}the countdown is right as soon as the screen opens.`,
    [30],
  ],
  [
    "countdown-stops",
    "timers",
    "For every quiz screen, role and moment, the countdown keeps one timer while time is left, and none once the quiz has ended or the screen has closed.",
    `${decision}the countdown stops its timer when the quiz ends or its screen closes.`,
    2,
  ],
] as const) {
  oracleProperty<History, Expected>({
    id: law,
    owns: ["app/hooks/useCountdown.ts#useCountdown"],
    law: {
      statement,
      authority,
      limits:
        "Up to 30 seconds left. The screens are told the table's time, and the phone's timers run on time.",
    },
    histories: histories(arbitrary, cases),
    model,
    reached,
    driver,
    check: (_, trace, expected) => {
      const seen = (c: string) =>
        trace.filter((x) => x.checkpoint === c).map((x) => x.value);
      return (
        differs("error", law, seen("error"), []) ??
        differs(
          at,
          law,
          seen(at),
          at === "clock" ? expected.clock.map((s) => [s]) : expected.timers,
        ) ??
        pass
      );
    },
    calibrations: calibration(law, "reload", at, wrong),
  });
}
