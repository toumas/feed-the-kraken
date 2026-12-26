/**
 * This oracle owns when a secret role card can be seen: from the fifth press
 * until its five seconds of viewing are used up, its player closes it, or
 * something else takes the screen.
 *
 * ```ts
 * press(5) // → the role shows, whether tapped, clicked, or by Enter or Space
 * wait(5000) // → "Role Hidden"
 * hold(); wait(60_000) // → the role still shows, while a finger or key is down
 * press(5); close() // → the role still shows: the card opened just now
 * press(5); anotherScreenOpens(); goBack() // → "Role Hidden"
 * ```
 *
 * Who hides the card when a ritual covers it? Not its timer alone: the page
 * keeps a covered screen and stops its timers, so the card came back open,
 * half a minute later, to a player who had put the phone on the table. And
 * who still holds it when one of two fingers lifts? The other one.
 *
 * Four laws share one model: the viewing time left, the presses of the last
 * two seconds, who holds the button, and when the card opened.
 *
 * Viewing: for every revealed role card, it hides within 5 s of viewing
 * unless held, and shows again only after five new taps. RoleReveal.test.tsx,
 * "auto-hides revealed content after 5 seconds" and "pauses auto-hide timer
 * when holding".
 *
 * Opening: for every mix of taps, clicks, Enter and Space, the fifth press
 * within two seconds opens the card. "Tap 5 times to reveal your role."; a
 * key that counts twice would open it early, or close it again.
 *
 * Holding: for every open card, the countdown stands still while any finger
 * or key holds the button. "Hold to pause countdown."
 *
 * Closing: for every open card, Close or a tap outside closes it, except in
 * the first half second: a player who taps six times keeps the card.
 *
 * All four by decision of Tuomas Ukkola (GitHub toumas), 2026-12-26.
 *
 * The driver draws the card in the same kind of page as the game, which hides
 * a covered screen but keeps it, and redraws the page around it as news from
 * the table does. It sends every event a browser sends for a press or a hold,
 * the menu of a long press too, so a button that listens to two of them shows
 * it. It looks after every step.
 *
 * Limits: a mouse that slides off the button lets go of it, and so does a key
 * when the button loses the focus, because the page never hears that key
 * lift. A card that is covered hides at once, held or not. Escape does
 * nothing, and Tab reaches the buttons behind the card.
 */
import { oracleProperty } from "@tanstack/oracles";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import * as fc from "fast-check";
import { Activity, type ActivityProps, createElement as h } from "react";
import { vi } from "vitest";
import { RoleReveal } from "../../app/components/RoleReveal";
import { calibration, check, histories } from "./parts";

// --- Histories --------------------------------------------------------------

const PRESSES = ["tap", "press Enter", "press Space"] as const;
const KEYS = ["Enter", "Space", "x"] as const;
const FINGERS = ["finger 1", "finger 2"] as const;
type Holder = "mouse" | (typeof KEYS)[number] | (typeof FINGERS)[number];
const WAITS = [1, 300, 499, 500, 1000, 1999, 2000, 3000, 4999, 5000] as const;
type Step =
  | (typeof PRESSES)[number]
  | "five"
  | `hold ${Holder}`
  | `lift ${Holder}`
  | `cancel ${(typeof FINGERS)[number]}`
  | "slide off" // the mouse, still down
  | "focus leaves"
  | "close"
  | "outside"
  | "cover"
  | "uncover"
  | "news"
  | `wait ${(typeof WAITS)[number]}`;
const waits = WAITS.map((ms): Step => `wait ${ms}`);
// Cards time out and are opened again, so opening and waiting come often.
const steps = (acts: Step[]) =>
  fc.array(
    fc.oneof(
      { weight: 3, arbitrary: fc.constantFrom<Step>("five") },
      { weight: 8, arbitrary: fc.constantFrom<Step>(...acts) },
      { weight: 6, arbitrary: fc.constantFrom<Step>(...waits) },
    ),
    { maxLength: 14, size: "max" },
  );

// --- Model ------------------------------------------------------------------

interface Look {
  open: boolean;
  /** What the card's callbacks last said. A covered card says nothing. */
  told: boolean;
  /** The bar that counts down stands still. */
  held: boolean;
  /** The presses that count so far, as the card shows them. */
  dots: number;
  /** The page behind the card is covered. */
  behind: boolean;
}
const VIEWING = 5000;
const PRESS_LASTS = 2000;
const SETTLES = 500;
const holds = (by: string) => by !== "x";
const isKey = (by: string) => (KEYS as readonly string[]).includes(by);
function walk(history: readonly Step[], covers = false) {
  let now = 0;
  let left = 0; // viewing time; the card is open while there is some
  let openedAt = 0;
  let holders: string[] = [];
  let covered = false;
  let presses: { at: number; how: Step }[] = [];
  let told = false; // what the card has told its screen
  let heldBefore = false; // since it opened
  const reached = new Set<string>();
  const hide = () => {
    left = 0;
    holders = [];
  };
  const press = (how: Step) => {
    presses = [...presses, { at: now, how }].filter(
      ({ at }) => now - at < PRESS_LASTS,
    );
    if (presses.length < 5) return;
    const kinds = new Set(presses.map((p) => p.how));
    reached.add(kinds.size > 1 ? "opened by a mix" : `opened by ${how}`);
    presses = [];
    left = VIEWING;
    openedAt = now;
    heldBefore = false;
    told = true;
  };
  const letGo = (kept: (by: string) => boolean) => {
    const before = holders.length;
    holders = holders.filter(kept);
    if (holders.length && holders.length < before) reached.add("one lets go");
  };
  const looks: Look[] = [];
  for (const step of history) {
    const open = left > 0;
    const [verb, ...rest] = step.split(" ");
    const by = rest.join(" ");
    if (step === "five") {
      for (let i = 0; i < 5 && !left && !covered; i++) press("tap");
    } else if ((PRESSES as readonly Step[]).includes(step)) {
      if (!open && !covered) {
        const known = presses.length;
        press(step);
        if (known === 4 && presses.length === 1) reached.add("a tap too late");
        if (presses.length <= known && presses.length) reached.add("slow taps");
      }
    } else if (verb === "hold") {
      if (open && !covered) {
        if (!holds(by)) reached.add("another key");
        else {
          if (heldBefore && !holders.length) reached.add("held twice");
          heldBefore = true;
          holders = [...holders.filter((one) => one !== by), by];
        }
      }
    } else if (verb === "lift" || verb === "cancel") {
      if (verb === "cancel" && holders.includes(by)) reached.add("cancelled");
      letGo((one) => one !== by);
    } else if (step === "slide off") {
      if (holders.includes("mouse")) reached.add("slid off");
      letGo((one) => one !== "mouse");
    } else if (step === "focus leaves") {
      if (holders.some(isKey)) reached.add("focus lost");
      if (holders.some((one) => !isKey(one))) reached.add("focus elsewhere");
      letGo((one) => !isKey(one));
    } else if (step === "close" || step === "outside") {
      if (open && !covered && now - openedAt < SETTLES)
        reached.add(`${step} too soon`);
      else if (open && !covered) {
        reached.add(holders.length ? "closed held" : `closed by ${step}`);
        if (now - openedAt === SETTLES) reached.add("closed on time");
        hide();
        told = false;
      }
    } else if (step === "cover") {
      if (open) reached.add(holders.length ? "covered held" : "covered open");
      covered = true;
      hide();
    } else if (step === "uncover") covered = false;
    else if (step === "news") {
      if (open && left < VIEWING) reached.add("redrawn open");
    } else {
      const ms = Number(by);
      now += ms;
      if (open && holders.length && ms >= left)
        reached.add(holders.every(isKey) ? "held on by a key" : "held on");
      if (open && !holders.length) {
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
      held: holders.length > 0,
      dots: left > 0 ? 0 : presses.length,
      behind: covers && left > 0,
    });
  }
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

const BACKDROP = '[data-testid="dialog-backdrop"]';
const drive =
  (Frame: typeof RoleReveal.Overlay | "div") =>
  (
    history: readonly Step[],
    observe: (checkpoint: string, value: unknown) => void,
  ) => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    let told = false;
    let mode: "visible" | "hidden" = "visible";
    // The page makes new callbacks each time it is drawn.
    const page = () => {
      const card = h(
        RoleReveal.Root,
        {
          onReveal: () => {
            told = true;
          },
          onHide: () => {
            told = false;
          },
        } as never,
        h(RoleReveal.Hidden, null),
        h(
          Frame as "div",
          null,
          h(
            RoleReveal.Revealed,
            null,
            h("i", null, "Pirate"),
            h(RoleReveal.HideInstruction, null),
            h(RoleReveal.CloseButton, null),
          ),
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
      const show = (next: typeof mode) => {
        mode = next;
        view.rerender(page());
      };
      const isOpen = () =>
        [...document.querySelectorAll("i")].some((e) => isShown(e));
      const key = (name: string) => ({ key: name === "Space" ? " " : name });
      // As a browser does: Enter clicks a button when it goes down, and Space
      // when it comes up, unless the page takes the key for itself.
      const press = (name: string) => {
        const b = button("Tap 5 times");
        if (!b) return;
        if (name === "tap") return void fireEvent.click(b);
        const down = fireEvent.keyDown(b, key(name));
        if (down && name === "Enter") fireEvent.click(b);
        const up = fireEvent.keyUp(b, key(name));
        if (down && up && name === "Space") fireEvent.click(b);
      };
      // A finger or key may be over a button that is gone.
      const on = new Map<string, Element>();
      const pointer = (by: string) => ({
        pointerId: by === "mouse" ? 1 : Number(by.slice(-1)) + 1,
        pointerType: by === "mouse" ? "mouse" : "touch",
      });
      const hold = (by: string) => {
        const b = button("Hold to pause");
        if (!b) return;
        on.set(by, b);
        if (isKey(by)) return void fireEvent.keyDown(b, key(by));
        fireEvent.pointerDown(b, pointer(by));
        if (by === "mouse") fireEvent.mouseDown(b);
        else {
          fireEvent.touchStart(b);
          // The menu of a long press takes the finger, unless the page stops it.
          if (fireEvent.contextMenu(b)) lift(by, "cancel");
        }
      };
      const lift = (by: string, how = "lift") => {
        const b = on.get(by);
        if (!b || !on.delete(by)) return;
        if (isKey(by)) return void fireEvent.keyUp(b, key(by));
        if (how === "cancel") {
          fireEvent.pointerCancel(b, pointer(by));
          fireEvent.touchCancel(b);
        } else if (how === "slide") {
          fireEvent.pointerLeave(b, pointer(by));
          fireEvent.mouseLeave(b);
        } else {
          fireEvent.pointerUp(b, pointer(by));
          if (by === "mouse") fireEvent.mouseUp(b);
          else fireEvent.touchEnd(b);
        }
      };
      const acts: Record<string, () => void> = {
        five: () => {
          for (let i = 0; i < 5; i++) press("tap");
        },
        "slide off": () => lift("mouse", "slide"),
        "focus leaves": () => {
          const b = button("Hold to pause");
          if (b) fireEvent.blur(b);
          for (const name of KEYS) on.delete(name);
        },
        close: () => {
          const b = button("Close");
          if (b) fireEvent.click(b);
        },
        outside: () => {
          const b = document.querySelector(BACKDROP);
          if (b && isShown(b)) fireEvent.click(b);
        },
        cover: () => show("hidden"),
        uncover: () => show("visible"),
        news: () => show(mode),
      };
      for (const step of history) {
        const [verb, ...rest] = step.split(" ");
        const by = rest.join(" ");
        if (verb === "wait") act(() => void vi.advanceTimersByTime(Number(by)));
        else if (step === "tap") press("tap");
        else if (verb === "press") press(by);
        else if (verb === "hold") hold(by);
        else if (verb === "lift" || verb === "cancel") lift(by, verb);
        else acts[step]();
        const bar = document.querySelector<HTMLElement>('[style*="countdown"]');
        observe("card", {
          open: isOpen(),
          told,
          held: isOpen() && bar?.style.animationPlayState === "paused",
          dots: isOpen()
            ? 0
            : document.querySelectorAll(".bg-cyan-400.scale-110").length,
          behind: [...document.querySelectorAll(BACKDROP)].some(isShown),
        });
      }
    } catch (error) {
      observe("error", String(error));
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  };

// --- Laws -------------------------------------------------------------------

const decided = (rule: string) =>
  `Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: ${rule}.`;
const LIMITS =
  "A press counts for two seconds. A mouse that slides off the button lets go, and so does a key when the button loses the focus. A covered card hides at once. Escape does nothing, and Tab reaches the buttons behind the card.";
const shut: Look = {
  open: false,
  told: false,
  held: false,
  dots: 0,
  behind: false,
};
const shown: Look = { ...shut, open: true, told: true };

function law(
  id: string,
  statement: string,
  authority: string,
  frame: Parameters<typeof drive>[0],
  acts: Step[],
  cases: Record<string, Step[]>,
  [at, wrong]: [string, Look],
) {
  oracleProperty<Step[], Look[]>({
    id,
    owns: [
      "app/components/RoleReveal.tsx#Root",
      "app/components/RoleReveal.tsx#useRoleReveal",
      "app/components/RoleReveal.tsx#Hidden",
      "app/components/RoleReveal.tsx#Revealed",
      "app/components/RoleReveal.tsx#HideInstruction",
      "app/components/RoleReveal.tsx#CloseButton",
      "app/components/RoleReveal.tsx#Overlay",
    ],
    law: { statement, authority, limits: LIMITS },
    histories: histories(steps(acts), cases),
    model: (history) => walk(history, frame !== "div").looks,
    // The model names what every law needs; each law declares its own.
    reached: (history) =>
      walk(history).reached.filter((state) => state in cases),
    driver: drive(frame),
    check: (_, trace, expected) => check(id, trace, "card", expected),
    calibrations: calibration(id, at, "card", wrong),
  });
}

law(
  "role-card",
  "For every revealed role card, it hides within 5 s of viewing unless held, and shows again only after five new taps.",
  `app/components/RoleReveal.test.tsx: "auto-hides revealed content after 5 seconds"; the card: "Tap 5 times to reveal your role."; ${decided("a revealed card hides within 5 s of viewing unless held, and shows again only after five new taps")}`,
  "div",
  ["tap", "hold mouse", "lift mouse", "close", "cover", "uncover", "news"],
  {
    "timed out": ["five", "wait 4999", "wait 1", "wait 5000"],
    "held on": [
      ...(["five", "wait 3000", "hold mouse", "wait 5000"] as const),
      ...(["lift mouse", "wait 2000"] as const),
    ],
    "held twice": [
      ...(["five", "wait 1000", "hold mouse", "lift mouse"] as const),
      ...(["wait 1000", "hold mouse", "wait 5000", "lift mouse"] as const),
      "wait 3000",
    ],
    "closed by close": ["five", "wait 500", "close", "five", "wait 4999"],
    "closed held": [
      ...(["five", "wait 500", "hold mouse", "close"] as const),
      ...(["five", "wait 5000"] as const),
    ],
    "a tap too late": ["tap", "tap", "tap", "tap", "wait 2000", "tap", "tap"],
    "covered open": ["five", "wait 1000", "cover", "wait 5000", "uncover"],
    "covered held": [
      ...(["five", "hold mouse", "cover", "uncover"] as const),
      ...(["five", "wait 5000"] as const),
    ],
    "redrawn open": ["five", "wait 3000", "news", "wait 1999", "wait 1"],
    "slow taps": [
      ...(["tap", "wait 499", "tap", "wait 499", "tap", "wait 499"] as const),
      ...(["tap", "wait 499", "wait 300", "tap"] as const),
      ...(["tap", "tap", "tap"] as const),
    ],
  },
  ["timed out", shown],
);

law(
  "role-card-opening",
  "For every mix of taps, clicks, Enter and Space, the fifth press within two seconds opens the card.",
  `The card: "Tap 5 times to reveal your role."; app/components/RoleReveal.test.tsx: "reveals content on 5 Enter key presses"; ${decided("the fifth press within two seconds opens the card, whichever way it is pressed")}`,
  "div",
  [...PRESSES, ...PRESSES, ...PRESSES, "close"],
  {
    "opened by a mix": [
      ...(["press Enter", "press Space", "tap"] as const),
      ...(["press Enter", "press Space", "wait 1"] as const),
    ],
    "opened by press Enter": Array<Step>(5).fill("press Enter"),
    "opened by press Space": Array<Step>(5).fill("press Space"),
  },
  ["opened by a mix", shut],
);

law(
  "role-card-hold",
  "For every open card, the countdown stands still while any finger or key holds the button.",
  `The button: "Hold to pause countdown."; ${decided("the countdown stands still while any finger or key holds the button")}`,
  RoleReveal.Overlay,
  [
    ...KEYS.flatMap((by): Step[] => [`hold ${by}`, `lift ${by}`]),
    ...FINGERS.flatMap((by): Step[] => [
      `hold ${by}`,
      `lift ${by}`,
      `cancel ${by}`,
    ]),
    ...(["hold mouse", "lift mouse", "slide off", "focus leaves"] as const),
    "close",
  ],
  {
    "held on by a key": [
      ...(["five", "hold Enter", "wait 5000", "hold Enter"] as const),
      ...(["lift Enter", "wait 4999", "wait 1"] as const),
    ],
    "one lets go": [
      ...(["five", "hold finger 1", "hold finger 2", "lift finger 1"] as const),
      ...(["wait 5000", "lift finger 2", "wait 5000"] as const),
    ],
    "focus lost": ["five", "hold Space", "focus leaves", "wait 5000"],
    "focus elsewhere": ["five", "hold finger 1", "focus leaves", "wait 5000"],
    "slid off": ["five", "hold mouse", "slide off", "wait 5000"],
    cancelled: ["five", "hold finger 1", "cancel finger 1", "wait 5000"],
    "another key": ["five", "hold x", "wait 5000"],
    "closed held": [
      ...(["five", "wait 500", "hold Space", "close"] as const),
      ...(["five", "wait 5000"] as const),
    ],
  },
  ["held on by a key", shut],
);

law(
  "role-card-closing",
  "For every open card, Close or a tap outside closes it, except in the first half second.",
  `app/components/GameView.tsx draws the card with a Close button over a backdrop; ${decided("Close or a tap outside closes an open card, except in the first half second")}`,
  RoleReveal.Overlay,
  ["close", "outside", "hold finger 1", "lift finger 1"],
  {
    "close too soon": ["five", "wait 499", "close", "wait 1", "close"],
    "outside too soon": ["five", "outside", "wait 499", "outside", "wait 5000"],
    "closed on time": ["five", "wait 500", "outside", "five", "close"],
    "closed by close": ["five", "wait 1000", "close", "wait 1"],
    "closed by outside": ["five", "wait 1000", "outside", "wait 1"],
  },
  ["closed by outside", shown],
);
