/**
 * This oracle owns the list from which a player picks another one, and its
 * button: who is picked, who can be, and whom a tap on the button is for.
 *
 * ```ts
 * open(); submit() // → "Please select a player first."
 * pick("p1"); feedToTheKraken("p1") // → nobody is picked
 * pick("p2"); somebodyElseAsks(); submit() // → a notice, and nothing is sent
 * pick("p2"); submit() // → p2
 * pick("p1"); submit(); p1Leaves() // → "Please select a player first.": nobody was asked
 * ```
 *
 * Whose is the pick? The list keeps it, except where the table does, as for
 * the ritual's convert. Either way it holds only for a player who can still
 * be asked: one who has left, or been fed, may not be sent for.
 *
 * For every action screen, it opens with nobody picked, and a request goes
 * out only for a player who can be asked. If the action is no longer
 * possible, the screen closes or says why. Decision by Tuomas Ukkola (GitHub
 * toumas), 2026-12-26; "Please select a player first.". For every request a
 * player sends from a player list, the picked player is asked, or the screen
 * says why not, also when something else reached the table first (decided on
 * 2026-12-29).
 *
 * The model keeps the pick, who can be asked, the notice, and whom the button
 * sent for until a request is open. The driver
 * draws the list alone, in a page that hides a covered screen but keeps it,
 * taps its own rows and buttons, and after each step reads every row, the
 * button and the notice, and whom the button sent. The action-screens oracle
 * does the same on the real screens.
 *
 * Limits: the looks count only as far as they tell a row or a button that is
 * picked or cannot be used from one that can.
 */
import { oracleProperty } from "@tanstack/oracles";
import { cleanup, fireEvent, render } from "@testing-library/react";
import * as fc from "fast-check";
import { Activity, type ActivityProps, createElement as h } from "react";
import { PlayerSelectionList as List } from "../../app/components/PlayerSelectionList";
import type { Player } from "../../app/types";
import { calibration, check, histories } from "./parts";

const LAW = "pick-list";

// --- Histories --------------------------------------------------------------

const OTHERS = ["p1", "p2"] as const;
const TURNS = ["feed", "bar", "leave"] as const;
type Step =
  | `${"pick" | (typeof TURNS)[number]} ${(typeof OTHERS)[number]}`
  | "submit"
  | "close" // the notice
  | "busy" // another request opens, or is answered
  | "cover"; // something else takes the screen, or gives it back
interface History {
  /** Whether the table keeps the pick, not the list. */
  tables: boolean;
  steps: Step[];
}
const arbitrary: fc.Arbitrary<History> = fc.record({
  tables: fc.boolean(),
  steps: fc.array(
    fc.oneof(
      {
        weight: 3,
        arbitrary: fc.constantFrom(...OTHERS.map((p): Step => `pick ${p}`)),
      },
      { weight: 3, arbitrary: fc.constant<Step>("submit") },
      {
        weight: 3,
        arbitrary: fc.constantFrom(
          ...TURNS.flatMap((t) => OTHERS.map((p): Step => `${t} ${p}`)),
        ),
      },
      {
        weight: 3,
        arbitrary: fc.constantFrom<Step>("close", "busy", "cover"),
      },
    ),
    { maxLength: 14, size: "max" },
  ),
});
const own = (...list: Step[]): History => ({ tables: false, steps: list });
const table = (...list: Step[]): History => ({ tables: true, steps: list });
const cases: Record<string, History> = {
  "sent for the picked": own("pick p1", "pick p2", "submit"),
  "nobody picked": own("submit", "pick p1"),
  "notice closed": own("submit", "close"),
  "picked, then feed": own("pick p1", "feed p1", "submit"),
  "picked, then bar": own("pick p1", "bar p1", "bar p1", "submit"),
  "picked, then leave": own("pick p1", "leave p1", "leave p1", "submit"),
  "opened again": own("pick p1", "cover", "cover", "submit"),
  "notice covered": own("submit", "cover", "cover"),
  "request waits": own("pick p1", "busy", "submit", "busy", "submit"),
  "sent for, then gone": own("pick p1", "submit", "leave p1"),
  "sent for, then asked": own("pick p1", "submit", "busy", "busy", "leave p1"),
  "sent for, then another picked": own(
    "pick p1",
    "submit",
    "pick p2",
    "leave p2",
  ),
  "sent for, then covered": table(
    "pick p1",
    "submit",
    "cover",
    "cover",
    "bar p1",
  ),
  "table's pick": table("pick p1", "submit", "pick p2", "cover", "cover"),
  "table's pick, barred": table("pick p1", "bar p1", "submit"),
};

// --- Model ------------------------------------------------------------------

const SELECT = "Please select a player first.";
const WAITS = "Another request is waiting for an answer.";
interface Row {
  name: string;
  picked: boolean;
  open: boolean; // can be picked
  says: string;
}
interface Look {
  rows: Row[];
  notice: string | null;
  ready: boolean; // how the button looks
  sent: string[];
}
function walk({ tables, steps }: History) {
  const is = { feed: new Set(), bar: new Set(), leave: new Set() };
  const reached = new Set<string>();
  let picked: string | null = null;
  let notice: string | null = null;
  let busy = false;
  let asked: string | null = null; // no request has opened since
  let covered = false;
  const sent: string[] = [];
  const looks: Look[] = [];
  const canBe = (p: string) =>
    !is.feed.has(p) && !is.bar.has(p) && !is.leave.has(p);
  for (const step of steps) {
    const [act, who] = step.split(" ") as [string, string];
    const standing = picked !== null && canBe(picked) ? picked : null;
    if (!covered) {
      if (act === "pick" && canBe(who)) picked = who;
      if (act === "submit") {
        notice = busy ? WAITS : standing === null ? SELECT : null;
        if (busy && standing) reached.add("request waits");
        else if (standing === null) reached.add("nobody picked");
        if (notice === null) {
          asked = standing;
          sent.push(standing as string);
          reached.add("sent for the picked");
        }
      }
      if (act === "close" && notice) {
        notice = null;
        reached.add("notice closed");
      }
    }
    if (act in is) {
      const set = is[act as keyof typeof is];
      if (!set.delete(who)) {
        set.add(who);
        if (standing === who)
          reached.add(tables ? "table's pick, barred" : `picked, then ${act}`);
      }
    }
    if (act === "busy") busy = !busy;
    if (act === "cover") {
      covered = !covered;
      if (covered && notice) reached.add("notice covered");
      if (covered && standing)
        reached.add(tables ? "table's pick" : "opened again");
      if (covered && asked) reached.add("sent for, then covered");
      notice = asked = null;
      if (!tables) picked = null;
    }
    // The list forgets a player who cannot be asked; the table keeps its own.
    if (!tables && picked !== null && !canBe(picked)) picked = null;
    const now = picked !== null && canBe(picked) ? picked : null;
    if (notice !== (busy ? WAITS : now === null ? SELECT : null)) notice = null;
    if (asked !== null && (busy || asked !== now)) {
      if (busy) reached.add("sent for, then asked");
      else if (now) reached.add("sent for, then another picked");
      else {
        notice = SELECT;
        reached.add("sent for, then gone");
      }
      asked = null;
    }
    looks.push({
      rows: OTHERS.filter((p) => !is.leave.has(p)).map((p) => ({
        name: p,
        picked: p === now,
        open: canBe(p),
        says: `${is.bar.has(p) ? "Barred" : ""}${is.feed.has(p) ? "Eliminated" : ""}`,
      })),
      notice,
      ready: now !== null,
      sent: [...sent],
    });
  }
  return { looks, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

function driver(
  { tables, steps }: History,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const is = { feed: new Set(), bar: new Set(), leave: new Set() };
  const sent: string[] = [];
  let pick: string | null = null;
  let isBusy = false;
  let mode: "visible" | "hidden" = "visible";
  const page = () => {
    const players = ["me", ...OTHERS]
      .filter((p) => !is.leave.has(p))
      .map((p) => ({
        id: p,
        name: p,
        photoUrl: null,
        isEliminated: is.feed.has(p),
      })) as unknown as Player[];
    const kept = tables
      ? {
          selectedId: pick,
          onSelect: (to: string) => {
            pick = to;
          },
        }
      : {};
    const props = {
      players,
      myPlayerId: "me",
      isBusy,
      // Most screens bar nobody but the eliminated.
      ...(is.bar.size && { isPlayerDisabled: (p: Player) => is.bar.has(p.id) }),
      ...kept,
    };
    return h(
      Activity,
      { mode } as ActivityProps,
      h(
        List.Root,
        props as never,
        h(List.Content, { disabledLabel: "Barred" }),
        h(
          List.Submit,
          { onSubmit: (to: string) => sent.push(to) } as never,
          "Ask",
        ),
      ),
    );
  };
  try {
    const view = render(page());
    const row = (p: string) =>
      document.querySelector<HTMLInputElement>(`input[value="${p}"]`);
    const has = (e: Element | null | undefined, name: string) =>
      e?.classList.contains(name) ?? false;
    const ask = () =>
      [...document.querySelectorAll("button")].find(
        (b) => b.textContent === "Ask",
      ) as Element;
    const notice = () => ask().previousElementSibling;
    for (const step of steps) {
      const [act, who] = step.split(" ") as [string, string];
      if (act in is) {
        const set = is[act as keyof typeof is];
        if (!set.delete(who)) set.add(who);
      }
      if (act === "busy") isBusy = !isBusy;
      if (act === "cover") mode = mode === "visible" ? "hidden" : "visible";
      if (mode === "visible") {
        const input = row(who);
        if (act === "pick" && input && !input.disabled) fireEvent.click(input);
        if (act === "submit") fireEvent.click(ask());
        const button = notice()?.querySelector("button");
        if (act === "close" && button) fireEvent.click(button);
      }
      view.rerender(page());
      observe("look", {
        rows: OTHERS.flatMap((p) => {
          const input = row(p);
          const box = input?.closest("label");
          if (!input || !box) return [];
          const [name, ...notes] = [...box.querySelectorAll("p")];
          const marks = [
            input.checked,
            has(box, "ring-1"),
            has(name, "text-cyan-100"),
            box.querySelector(".bg-cyan-500") !== null,
          ];
          const shut = [input.disabled, has(box, "opacity-50")];
          const agree = (all: boolean[]) =>
            all.every((x) => x === all[0]) ? all[0] : all;
          return {
            name: name.textContent,
            picked: agree(marks),
            open: agree(shut.map((x) => !x)),
            says: notes.map((n) => n.textContent).join(""),
          };
        }),
        notice: notice()?.textContent ?? null,
        ready: has(ask(), "bg-cyan-600") && !has(ask(), "opacity-50"),
        sent: [...sent],
      });
    }
  } catch (error) {
    observe("error", String(error));
  } finally {
    cleanup();
  }
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Look[]>({
  id: LAW,
  owns: [
    "app/components/PlayerSelectionList.tsx#Root",
    "app/components/PlayerSelectionList.tsx#Content",
    "app/components/PlayerSelectionList.tsx#Submit",
    "app/hooks/useRefusal.ts",
  ],
  law: {
    statement:
      "For every list to pick a player from, it opens with nobody picked, its button is only for a player who can be asked, and a tap that cannot be carried out says why, also when the picked player was gone before a request opened.",
    authority:
      'Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: every action screen opens with nobody picked, and a request goes out only for a player who can be asked; "Please select a player first.". The same, 2026-12-29: for every request a player sends from a player list, the picked player is asked, or the screen says why not, also when something else reached the table first.',
    limits:
      "Where the table keeps the pick, a covered list opens with the table's. Looks count only as far as they tell what is picked and what can be used.",
  },
  histories: histories(arbitrary, cases),
  model: (history) => walk(history).looks,
  reached: (history) => walk(history).reached,
  driver,
  check: (_, trace, looks) => check(LAW, trace, "look", looks),
  calibrations: calibration(LAW, "nobody picked", "look", {
    rows: [],
    notice: null,
    ready: true,
    sent: ["p1"],
  }),
});
