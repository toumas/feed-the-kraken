/**
 * This oracle owns which result windows a phone keeps closed across a page
 * reload: a closed one stays closed, and an open one is still there to read.
 * It is checked on the windows useGame() offers the page and owns
 * app/hooks/useDismissed.ts.
 *
 * ```ts
 * // the Captain's cabin search and the Cult's have both ended
 * setIsCabinSearchDismissed(true) // → the Cult's window closes
 * // reload the page → the Cult's stays closed; the Captain still sees the role found
 * // GAME_STARTED → every window is open again for the new voyage
 * ```
 *
 * Why can closing one window hide another? The phone writes each closed
 * window to its storage. Two windows that share a key cannot be told apart
 * after a reload, and the role a Captain found is shown nowhere else.
 *
 * For every phone, and every order of closing windows, starting voyages and
 * reloading, a result window is closed exactly when the player closed it
 * since the last voyage started. Decision by Tuomas Ukkola (GitHub toumas),
 * 2026-12-24: closing one result window never hides another, also after a
 * reload. For every phone, the page renders where there is no browser, as it
 * does first on the server.
 *
 * The model is the set of windows closed since the last start. The driver
 * renders the real GameProvider with a stand-in socket, sends it one game in
 * which all six results are ready, closes windows as the page does, and
 * reloads by unmounting it and rendering it again over the same storage.
 *
 * Limits: every result is ready throughout, so a window that opens or closes
 * because the next action starts is not judged. One tab. The pages that draw
 * the windows are not rendered.
 */
import { oracleProperty } from "@tanstack/oracles";
import { act, cleanup, render } from "@testing-library/react";
import * as fc from "fast-check";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { vi } from "vitest";
import { GameProvider, useGame } from "../../app/context/GameContext";
import { calibration, check, histories } from "./voyage";

const socket = vi.hoisted(() => ({
  deliver: (_: { data: string }): void => {},
}));
vi.mock("partysocket/react", () => ({
  default: (options: { onMessage: typeof socket.deliver }) => {
    socket.deliver = options.onMessage;
    return { send() {}, close() {} };
  },
}));

type Game = ReturnType<typeof useGame>;
// Each window: whether the page shows it, and how the page closes it.
const WINDOWS = {
  ritual: [
    (g: Game) => !g.isConversionDismissed,
    (g: Game) => g.setIsConversionDismissed(true),
  ],
  cultSearch: [
    (g: Game) => !g.isCabinSearchDismissed,
    (g: Game) => g.setIsCabinSearchDismissed(true),
  ],
  captainSearch: [
    (g: Game) => g.cabinSearchResult !== null,
    (g: Game) => g.clearCabinSearchResult(),
  ],
  stash: [
    (g: Game) => !g.isGunsStashDismissed,
    (g: Game) => g.setIsGunsStashDismissed(true),
  ],
  flogging: [
    (g: Game) => g.floggingReveal !== null,
    (g: Game) => g.clearFloggingReveal(),
  ],
  kraken: [
    (g: Game) => g.feedTheKrakenResult !== null,
    (g: Game) => g.clearFeedTheKrakenResult(),
  ],
} as const;
type Name = keyof typeof WINDOWS;
const names = Object.keys(WINDOWS) as Name[];

const arbitrary = fc.array(
  fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom(...names) },
    { weight: 2, arbitrary: fc.constant("reload" as const) },
    { weight: 1, arbitrary: fc.constant("start" as const) },
  ),
  { maxLength: 10 },
);
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;
const cases: Record<string, History> = {
  ...Object.fromEntries(names.map((name) => [name, [name, "reload"]])),
  all: [...names, "reload"],
  started: [...names, "start", "reload", "stash", "reload"],
};

// All six results are ready, and this phone was the Captain who searched.
const ME = "p0";
const done = { state: "COMPLETED", initiatorId: ME, targetPlayerId: "p1" };
const READY = {
  type: "STATE_UPDATE",
  snapshot: {
    value: { playing: "idle" },
    context: {
      code: "TEST",
      players: [{ id: ME, name: ME }],
      conversionStatus: done,
      cabinSearchStatus: done,
      gunsStashStatus: done,
      captainCabinSearchStatus: {
        ...done,
        searcherId: ME,
        result: { role: "PIRATE", originalRole: "PIRATE" },
      },
      floggingStatus: { ...done, result: { notRole: "PIRATE" } },
      feedTheKrakenStatus: { ...done, result: { cultVictory: false } },
    },
  },
};

oracleProperty<History, Name[][]>({
  id: "windows-reload",
  owns: ["app/hooks/useDismissed.ts"],
  law: {
    statement:
      "For every order of closing result windows, starting voyages and reloading the page, a window is closed exactly when the player closed it since the last voyage started; and the page renders where there is no browser.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: closing one result window never hides another, also after a reload. app/context/GameContext.tsx, GAME_STARTED: every window opens again.",
    limits:
      "Every result is ready throughout, so windows that open or close because the next action starts are not judged. One tab. The pages are not rendered.",
  },
  histories: histories(arbitrary, cases),
  reached: (history) => {
    const reached = new Set<string>();
    let closed = new Set<Name>();
    let started = false;
    for (const step of history) {
      if (step === "start") {
        started ||= closed.size > 0;
        closed = new Set();
      } else if (step !== "reload") closed.add(step);
      else {
        if (closed.size === 1) for (const name of closed) reached.add(name);
        if (closed.size === names.length) reached.add("all");
        if (started) reached.add("started");
      }
    }
    return [...reached];
  },
  model: (history) => {
    let closed: Name[] = [];
    const open = () => names.filter((name) => !closed.includes(name));
    return [
      open(),
      ...history.map((step) => {
        if (step === "start") closed = [];
        else if (step !== "reload") closed.push(step);
        return open();
      }),
    ];
  },
  driver(history, observe) {
    let game: Game | undefined;
    const Phone = () => {
      game = useGame();
      return null;
    };
    const page = () => createElement(GameProvider, null, createElement(Phone));
    const deliver = (message: unknown) =>
      act(() => socket.deliver({ data: JSON.stringify(message) }));
    const load = () => {
      cleanup();
      render(page());
      deliver(READY);
    };
    const look = () => {
      const now = game as Game;
      observe(
        "open",
        names.filter((name) => WINDOWS[name][0](now)),
      );
    };
    try {
      vi.stubGlobal("window", undefined);
      renderToString(page());
      vi.unstubAllGlobals();
      localStorage.clear();
      localStorage.setItem("kraken_player_id", ME);
      localStorage.setItem("kraken_lobby_code", "TEST");
      load();
      look();
      for (const step of history) {
        if (step === "reload") load();
        else if (step === "start") deliver({ type: "GAME_STARTED" });
        else act(() => WINDOWS[step][1](game as Game));
        look();
      }
    } catch (error) {
      observe("error", String(error));
    } finally {
      vi.unstubAllGlobals();
      cleanup();
      localStorage.clear();
    }
  },
  check: (_, trace, expected) =>
    check("windows-reload", trace, "open", expected),
  calibrations: calibration("windows-reload", "cultSearch", "open", []),
});
