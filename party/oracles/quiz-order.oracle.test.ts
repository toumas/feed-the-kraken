/**
 * This oracle owns the order in which a phone lists a quiz question's
 * answers, checked on the buttons that `Quiz.OptionsList` shows. It owns
 * app/utils/shuffle.ts, which draws the order.
 *
 * ```ts
 * <Quiz.OptionsList options={options} /> // → every option once, in a drawn order
 * // → each option is on each of the n positions in 1 of n lists
 * ```
 *
 * Why not `options.sort(() => Math.random() - 0.5)`? It looks like a shuffle,
 * but a sort asks about some pairs only, so an option tends to stay near
 * where it began: the second of four is shown in one of the middle two
 * positions 3 times in 4, not 2. The second option is the right one in most
 * of the questions (app/data/quiz.ts), so a player could guess by position.
 *
 * Two parts decide a list. The options are the question's, each shown once.
 * The draw picks their order, and favours none.
 *
 * For every question, a list shows each option exactly once, and each option
 * is equally likely in every position. Decision by Tuomas Ukkola (GitHub
 * tuk-solita), 2026-12-22: every answer is equally likely in every position.
 *
 * The model knows only the number of options, n: every option has 1 / n of
 * the lists in each position. The histories are every length from one option
 * to six, the quiz's four among them, each from two seeds. The driver mounts
 * the real list many times with a seeded Math.random, reads the buttons from
 * top to bottom, and tallies where each option lands.
 *
 * Limits: a share is judged over a sample, within five standard deviations.
 * That a list keeps its order while the player answers, and draws a new one
 * for a new question, is checked in app/components/Quiz.test.tsx.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { vi } from "vitest";
import { Quiz } from "../../app/components/Quiz";
import { seeded } from "./voyage";

const LISTS = 1000;
type History = { options: number; seed: number };
type Tallies = number[][];

// A question's options, known by their text; the button adds a letter.
const optionsOf = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `o${i}`, text: `<${i}>` }));

const LAW = "quiz-order";
oracleProperty<History, { share: number }>({
  id: LAW,
  owns: ["app/utils/shuffle.ts#shuffle"],
  law: {
    statement:
      "For every question, the list of answers shows each option exactly once, and each option is equally likely in every position.",
    authority:
      "Decision by Tuomas Ukkola (GitHub tuk-solita), 2026-12-22: every answer is equally likely in every position.",
    limits: `Judged over ${LISTS} lists of one to six options, each share within five standard deviations. Keeping the order between renders is checked in app/components/Quiz.test.tsx.`,
  },
  histories: [1, 2, 3, 4, 5, 6].flatMap((options) =>
    [1212, 7].map((seed) => ({ options, seed })),
  ),
  label: ({ options, seed }) => `${options} options, seed ${seed}`,
  // The first option could only swap with itself: a draw that changes
  // nothing. The bound holds that saving.
  work: { ratio: 1 },
  model: ({ options }) => ({ share: 1 / options }),
  driver({ options, seed }, observe) {
    const random = vi.spyOn(Math, "random").mockImplementation(seeded(seed));
    const tallies: Tallies = Array.from({ length: options }, () =>
      Array(options).fill(0),
    );
    // Lists that do not show every option exactly once.
    let broken = 0;
    try {
      for (let i = 0; i < LISTS; i++) {
        const list = render(
          createElement(Quiz.Root, {
            selectedAnswerId: null,
            onSelect: () => {},
            // biome-ignore lint/correctness/noChildrenProp: no JSX in a .ts file, and the prop is required
            children: createElement(Quiz.OptionsList, {
              options: optionsOf(options),
            }),
          }),
        );
        const shown = [...list.container.querySelectorAll("button")].map((b) =>
          Number(/<(\d+)>/.exec(b.textContent ?? "")?.[1]),
        );
        if (shown.length !== options || new Set(shown).size !== options)
          broken++;
        else for (const [at, option] of shown.entries()) tallies[option][at]++;
        cleanup();
      }
      observe("broken", broken);
      observe("tallies", tallies);
    } catch (error) {
      observe("error", String(error));
    } finally {
      cleanup();
      random.mockRestore();
    }
  },
  check: (_, trace, { share }) => {
    const seen = (at: string) =>
      trace.filter((x) => x.checkpoint === at).map((x) => x.value);
    const slack = 5 * Math.sqrt((share * (1 - share)) / LISTS) + 1 / LISTS;
    const [tallies] = seen("tallies") as Tallies[];
    const off = tallies
      ? tallies.flatMap((row, option) =>
          row.flatMap((n, at) =>
            Math.abs(n / LISTS - share) <= slack
              ? []
              : [`option ${option} at position ${at}: ${n / LISTS}`],
          ),
        )
      : ["no tallies"];
    return (
      differs("error", LAW, seen("error"), []) ??
      differs("broken", LAW, seen("broken"), [0]) ??
      differs("tallies", LAW, off, []) ??
      pass
    );
  },
  calibrations: [
    {
      name: "options never move",
      law: LAW,
      history: { enumerated: 6 },
      corrupt: (trace) =>
        trace.map((x) =>
          x.checkpoint === "tallies"
            ? {
                ...x,
                value: (x.value as Tallies).map((row, option) =>
                  row.map((_, at) => (at === option ? LISTS : 0)),
                ),
              }
            : x,
        ),
    },
    {
      name: "an option missing",
      law: LAW,
      history: { enumerated: 6 },
      corrupt: (trace) =>
        trace.map((x) => (x.checkpoint === "broken" ? { ...x, value: 1 } : x)),
    },
  ],
});
