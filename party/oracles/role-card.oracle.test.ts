/**
 * This oracle owns when a secret role card can be seen: from the fifth tap
 * until its five seconds of viewing are used up, its player closes it, or
 * something else takes the screen.
 *
 * ```ts
 * tap(5) // → the role shows
 * wait(5000) // → "Role Hidden"
 * hold(); wait(60_000) // → the role still shows, as long as the finger is down
 * tap(5); anotherScreenOpens(); goBack() // → "Role Hidden"
 * ```
 *
 * Who hides the card when a ritual covers it? Not its timer alone: the page
 * keeps a covered screen and stops its timers, so the card came back open,
 * half a minute later, to a player who had put the phone on the table.
 *
 * For every revealed role card, it hides within 5 s of viewing unless held,
 * and shows again only after five new taps. RoleReveal.test.tsx,
 * "auto-hides revealed content after 5 seconds" and "pauses auto-hide timer
 * when holding"; "Tap 5 times to reveal your role."; the rest by decision of
 * Tuomas Ukkola (GitHub toumas), 2026-12-26.
 *
 * The model counts the viewing time left and the taps of the last two
 * seconds. The driver draws the card in the same kind of page as the game,
 * which hides a covered screen but keeps it, taps and holds its own buttons,
 * and redraws the page around it as news from the table does. It looks after
 * every step, and twice around the end of each viewing.
 *
 * Limits: a tap counts for two seconds. The finger lifts on the button it
 * held. A card that is covered hides at once, held or not.
 */
import { oracleProperty } from "@tanstack/oracles";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import * as fc from "fast-check";
import { Activity, type ActivityProps, createElement as h } from "react";
import { vi } from "vitest";
import { RoleReveal } from "../../app/components/RoleReveal";
import { calibration, check, histories } from "./parts";

const LAW = "role-card";

// --- Histories --------------------------------------------------------------

const ACTS = [
  "tap",
  "hold",
  "lift",
  "close",
  "touch", // the card itself, which closes it when it is open
  "cover",
  "news",
] as const;
const WAITS = [1, 300, 499, 1000, 1999, 2000, 3000, 4999, 5000] as const;
type Step =
  | (typeof ACTS)[number]
  | "five"
  | "uncover"
  | `wait ${(typeof WAITS)[number]}`;
const steps = fc.array(
  fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom<Step>("five") },
    { weight: 2, arbitrary: fc.constantFrom<Step>("uncover") },
    { weight: 6, arbitrary: fc.constantFrom<Step>(...ACTS) },
    {
      weight: 6,
      arbitrary: fc.constantFrom(...WAITS.map((ms): Step => `wait ${ms}`)),
    },
  ),
  { maxLength: 14, size: "max" },
);
const cases: Record<string, Step[]> = {
  "timed out": ["five", "wait 4999", "wait 1", "wait 5000"],
  "held on": ["five", "wait 3000", "hold", "wait 5000", "lift", "wait 2000"],
  "held twice": [
    "five",
    "wait 1000",
    "hold",
    "lift",
    "wait 1000",
    "hold",
  ].concat(["wait 5000", "lift", "wait 3000"]) as Step[],
  "closed by hand": ["five", "close", "wait 1000", "five", "wait 4999"],
  "closed held": ["five", "hold", "close", "five", "wait 5000"],
  "touched open": ["tap", "five", "touch", "tap", "touch", "five"],
  "a tap too late": ["tap", "tap", "tap", "tap", "wait 2000", "tap", "tap"],
  "covered open": ["five", "wait 1000", "cover", "wait 5000", "uncover"],
  "covered held": ["five", "hold", "cover", "uncover", "five", "wait 5000"],
  "redrawn open": ["five", "wait 3000", "news", "wait 1999", "wait 1"],
  "slow taps": ["tap", "wait 499", "tap", "wait 499", "tap", "wait 499"].concat(
    ["tap", "wait 499", "wait 300", "tap", "tap", "tap", "tap"],
  ) as Step[],
};

// --- Model ------------------------------------------------------------------

interface Look {
  open: boolean;
  /** What the card's callbacks last said. A covered card says nothing. */
  told: boolean;
  /** The bar that counts down stands still. */
  held: boolean;
  /** The taps that count so far, as the card shows them. */
  dots: number;
}
const VIEWING = 5000;
const TAP_LASTS = 2000;
function walk(history: readonly Step[]) {
  let now = 0;
  let left = 0; // viewing time; the card is open while there is some
  let held = false;
  let covered = false;
  let taps: number[] = [];
  const reached = new Set<string>();
  const hide = () => {
    left = 0;
    held = false;
  };
  const tap = () => {
    taps = [...taps, now].filter((at) => now - at < TAP_LASTS);
    if (taps.length < 5) return;
    taps = [];
    left = VIEWING;
    told = true;
  };
  // What the card has told its screen.
  let told = false;
  const looks: Look[] = [];
  let holds = 0;
  for (const step of history) {
    const open = left > 0;
    if (step === "five" && !open && !covered) {
      for (let i = 0; i < 5 && !left; i++) tap();
      holds = 0;
    } else if ((step === "tap" || step === "touch") && !open && !covered) {
      const known = taps.length;
      tap();
      if (known === 4 && taps.length === 1) reached.add("a tap too late");
      if (taps.length <= known && taps.length) reached.add("slow taps");
    } else if (step === "hold" && open && !covered) {
      held = true;
      if (++holds > 1) reached.add("held twice");
    } else if (step === "lift") held = false;
    else if ((step === "close" || step === "touch") && open && !covered) {
      if (step === "touch") reached.add("touched open");
      else reached.add(held ? "closed held" : "closed by hand");
      hide();
      told = false;
    } else if (step === "cover" && !covered) {
      if (open) reached.add(held ? "covered held" : "covered open");
      covered = true;
      hide();
    } else if (step === "uncover") covered = false;
    else if (step === "news" && left > 0 && left < VIEWING)
      reached.add("redrawn open");
    else if (step.startsWith("wait")) {
      const ms = Number(step.slice(5));
      now += ms;
      if (open && held && ms >= left) reached.add("held on");
      if (open && !held) {
        left = Math.max(0, left - ms);
        if (!left) {
          told = false;
          reached.add("timed out");
        }
      }
    }
    looks.push({
      open: left > 0,
      told,
      held: held && left > 0,
      dots: left > 0 ? 0 : taps.length,
    });
  }
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

function driver(
  history: readonly Step[],
  observe: (checkpoint: string, value: unknown) => void,
) {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  let told = false;
  let mode: "visible" | "hidden" = "visible";
  // The page makes new callbacks each time it is drawn.
  const page = () => {
    const card = h(
      RoleReveal.Root,
      {
        className: "mine",
        onReveal: () => {
          told = true;
        },
        onHide: () => {
          told = false;
        },
      } as never,
      h(RoleReveal.Canvas, null, "Card"),
      h(RoleReveal.Hidden, null),
      h(
        RoleReveal.Revealed,
        null,
        h("i", null, "Pirate"),
        h(RoleReveal.HideInstruction, null),
        h(RoleReveal.CloseButton, null),
      ),
    );
    return h(Activity, { mode } as ActivityProps, card);
  };
  try {
    const view = render(page());
    const isShown = (e: Element) =>
      !e.closest('[style*="display: none"]') as boolean;
    const button = (text: string) =>
      [...document.querySelectorAll("button")].find(
        (b) => isShown(b) && b.textContent?.includes(text),
      );
    const on = (text: string, fire: (b: Element) => void) => {
      const b = button(text);
      if (b) fire(b);
    };
    const show = (next: typeof mode) => {
      mode = next;
      view.rerender(page());
    };
    const tap = () => on("Tap 5 times", (b) => void fireEvent.click(b));
    const isOpen = () =>
      [...document.querySelectorAll("i")].some((e) => isShown(e));
    // The finger that holds may be over a button that is gone.
    let finger: Element | undefined;
    const acts: Record<string, () => void> = {
      tap,
      five: () => {
        for (let i = 0; i < 5; i++) tap();
      },
      hold: () => {
        finger = button("Hold to pause");
        if (finger) fireEvent.mouseDown(finger);
      },
      lift: () => {
        if (finger) fireEvent.mouseUp(finger);
        finger = undefined;
      },
      touch: () => on("Card", (b) => void fireEvent.click(b)),
      close: () => on("Close", (b) => void fireEvent.click(b)),
      cover: () => show("hidden"),
      uncover: () => show("visible"),
      news: () => show(mode),
    };
    for (const step of history) {
      if (step.startsWith("wait"))
        act(() => void vi.advanceTimersByTime(Number(step.slice(5))));
      else acts[step]();
      const bar = document.querySelector<HTMLElement>('[style*="countdown"]');
      observe("open", {
        open: isOpen(),
        told,
        held: isOpen() && bar?.style.animationPlayState === "paused",
        dots: isOpen()
          ? 0
          : document.querySelectorAll(".mine .bg-cyan-400.scale-110").length,
      });
    }
  } catch (error) {
    observe("error", String(error));
  } finally {
    cleanup();
    vi.useRealTimers();
  }
}

// --- Law --------------------------------------------------------------------

oracleProperty<Step[], Look[]>({
  id: LAW,
  owns: ["app/components/RoleReveal.tsx#Root"],
  law: {
    statement:
      "For every revealed role card, it hides within 5 s of viewing unless held, and shows again only after five new taps.",
    authority:
      'app/components/RoleReveal.test.tsx: "auto-hides revealed content after 5 seconds"; the card: "Tap 5 times to reveal your role."; Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: a revealed card hides within 5 s of viewing unless held, and shows again only after five new taps.',
    limits:
      "A tap counts for two seconds. The finger lifts on the button it held. A covered card hides at once.",
  },
  histories: histories(steps, cases),
  model: (history) => walk(history).looks,
  reached: (history) => walk(history).reached,
  driver,
  check: (_, trace, expected) => check(LAW, trace, "open", expected),
  calibrations: calibration(LAW, "timed out", "open", {
    open: true,
    told: true,
    held: false,
    dots: 0,
  }),
});
