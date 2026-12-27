/**
 * This oracle owns what an editor shows between an edit and the table's
 * answer: the player's own last edit, for ten seconds at the most.
 *
 * ```ts
 * edit(3); edit(2) // → 2
 * tableAnswers(3) // → still 2: that answer is to the first edit
 * tableAnswers(2); somebodyElseSets(5) // → 5
 * edit(4); loseIt(); wait(10_000) // → 5 again
 * ```
 *
 * Why ten seconds, when an answer takes a tenth of one? Every edit sends all
 * the numbers on the screen. Drop one whose answer is only slow, and the next
 * edit is built on the old numbers and puts them back for good.
 *
 * Why from the edit, and not from the last news? The table goes on: with
 * somebody joining every two seconds, a number that was never saved would
 * stay on the host's screen for good.
 *
 * For every series of edits, each edit counts, however quickly they are made.
 * Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26. An edit without an
 * answer is dropped after ten seconds, and a late answer to an earlier edit
 * never replaces a later one, also when both wrote the same. Decision by
 * Tuomas Ukkola (GitHub toumas), 2026-12-27.
 *
 * The model knows which message each answer is to; the hook is only told the
 * table's new value. The driver draws the hook alone, plays the table, which
 * answers in order, loses messages, and is changed by others, and reads the
 * value after every step. The quick-edits oracle does the same on the pages.
 *
 * Limits: after a lost or a late message, others change the table only if no
 * value was written twice: two equal answers cannot be told apart.
 */
import { oracleProperty } from "@tanstack/oracles";
import { act, cleanup, renderHook } from "@testing-library/react";
import * as fc from "fast-check";
import { vi } from "vitest";
import { useDraft } from "../../app/hooks/useDraft";
import { calibration, check, histories } from "./parts";

const LAW = "draft";

// --- Histories --------------------------------------------------------------

const STEPS = [
  "edit 1", // to the number after the one shown, of four
  "edit 2",
  "edit 3",
  "lost", // an edit whose message the network loses
  "offline", // an edit that cannot be sent
  "answer", // the table takes the oldest message
  "other", // somebody else changes the table
  "redraw", // news that leaves the number alone
  "wait 1",
  "wait 1000",
  "wait 5000",
  "wait 9999",
  "wait 10000",
] as const;
type Step = (typeof STEPS)[number];
const steps = fc.array(fc.constantFrom(...STEPS), {
  maxLength: 14,
  size: "max",
});
const cases: Record<string, Step[]> = {
  "quick edits": ["edit 1", "edit 1", "answer", "answer", "other"],
  "there and back": ["edit 1", "edit 3", "edit 1", "answer", "answer"],
  "never confirmed": ["lost", "wait 9999", "wait 1"],
  "never confirmed, with news": ["lost", "wait 9999", "other", "wait 1"],
  "last one lost": ["edit 1", "lost", "wait 1000", "answer", "wait 9999"],
  "slow answer": ["edit 1", "wait 5000", "edit 1", "answer", "answer"],
  "late answer": ["edit 1", "wait 10000", "answer"],
  // The first two are dropped; the answer to the first looks like the third's.
  "late answer to the same edit": [
    "edit 3",
    "edit 1",
    "wait 10000",
    "edit 3",
    "answer",
    "answer",
  ],
  "edit after a pause": ["lost", "wait 9999", "edit 1", "wait 1", "answer"],
  "could not send": ["edit 1", "offline", "answer", "offline"],
};

// --- Model ------------------------------------------------------------------

const TRUST = 10_000;
interface Edit {
  value: number;
  at: number;
}
/** What the table and the editor do, step by step, on one clock. */
function walk(history: readonly Step[]) {
  let now = 0;
  let table = 0;
  let last: Edit | null = null;
  const mail: Edit[] = [];
  const written = [0];
  let muddled = false;
  let others = 0;
  const reached = new Set<string>();
  // For the driver: the table's value and the edit asked for, if any.
  const plan: { table: number; edit?: number; sends?: boolean }[] = [];
  const shown: number[] = [];
  const look = () => (last && now - last.at < TRUST ? last.value : table);
  let lostAt = -1;
  for (const step of history) {
    const before = look();
    if (/edit|lost|offline/.test(step)) {
      const by = step.startsWith("edit") ? Number(step.slice(5)) : 1;
      const value = (before + by) % 4;
      const sends = step !== "offline";
      plan.push({ table, edit: value, sends });
      if (!sends) reached.add("could not send");
      else {
        if (last && now - last.at < TRUST) {
          if (now > last.at) reached.add("edit after a pause");
          else reached.add("quick edits");
          if (mail.some((m) => m.value === value))
            reached.add("there and back");
        }
        last = { value, at: now };
        written.push(value);
        if (step === "lost") {
          muddled = true;
          lostAt = now;
        } else mail.push(last);
      }
    } else {
      if (step === "answer" && mail.length) {
        const edit = mail.shift() as Edit;
        table = edit.value;
        if (now - edit.at >= TRUST) {
          muddled = true;
          reached.add("late answer");
          if (last && last !== edit && last.value === edit.value)
            if (now - last.at < TRUST)
              reached.add("late answer to the same edit");
        } else if (now - edit.at >= 5000) reached.add("slow answer");
        if (edit === last) last = null;
        else if (last && lostAt === last.at) reached.add("last one lost");
      }
      const isClear = !muddled || new Set(written).size === written.length;
      if (step === "other" && isClear) {
        table = 10 + others++;
        if (last && lostAt === last.at && now > lostAt)
          reached.add("never confirmed, with news");
      }
      if (step.startsWith("wait")) {
        now += Number(step.slice(5));
        if (last && now - last.at >= TRUST) {
          // What is still in the mail will be answered late.
          if (mail.length) muddled = true;
          if (lostAt === last.at) reached.add("never confirmed");
        }
      }
      plan.push({ table });
    }
    shown.push(look());
  }
  return { plan, shown, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

function driver(
  history: readonly Step[],
  observe: (checkpoint: string, value: unknown) => void,
) {
  vi.useFakeTimers();
  try {
    let sends = true;
    // Every message from the table is a new object, like every edit.
    const hook = renderHook(
      ({ table }) => useDraft({ n: table }, () => sends),
      { initialProps: { table: 0 } },
    );
    const { plan } = walk(history);
    for (const [i, step] of history.entries()) {
      const { table, edit } = plan[i];
      sends = plan[i].sends ?? true;
      if (edit !== undefined) act(() => hook.result.current.edit({ n: edit }));
      else if (step.startsWith("wait"))
        act(() => void vi.advanceTimersByTime(Number(step.slice(5))));
      else hook.rerender({ table });
      observe("shown", hook.result.current.value.n);
    }
  } catch (error) {
    observe("error", String(error));
  } finally {
    cleanup();
    vi.useRealTimers();
  }
}

// --- Law --------------------------------------------------------------------

oracleProperty<Step[], number[]>({
  id: LAW,
  owns: ["app/hooks/useDraft.ts"],
  law: {
    statement:
      "For every series of edits, each edit counts, however quickly they are made: the editor shows the last one until the table answers it, and drops it after ten seconds without an answer. A late answer to an earlier edit never replaces a later one.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: every edit counts, however quickly they are made; 2026-12-27: an edit without an answer is dropped after ten seconds, and a late answer to an earlier edit never replaces a later one.",
    limits:
      "The table answers in order. After a lost or a late message, others change it only if no value was written twice.",
  },
  histories: histories(steps, cases),
  model: (history) => walk(history).shown,
  reached: (history) => walk(history).reached,
  driver,
  check: (_, trace, expected) => check(LAW, trace, "shown", expected),
  calibrations: calibration(LAW, "never confirmed", "shown", 1),
});
