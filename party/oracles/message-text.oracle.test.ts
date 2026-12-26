/**
 * This oracle owns the sentence a phone shows when a player calls something
 * off: it names that player in full. It is checked on the text the page
 * draws, `messageText(reason, t)`, from the reason the game sends, and owns
 * app/utils/message-text.ts.
 *
 * ```ts
 * messageText("actions.cancelledByPlayer|name:Cap: Joe", t) // → "Cancelled by Cap: Joe"
 * messageText("actions.cancelledByPlayer|name:O'Brien", t) // → "Cancelled by O'Brien"
 * messageText("errors.invalidRoleDistribution", t) // → its translation, naming nobody
 * ```
 *
 * Why does "Cap: Joe" need care? The game sends one string, a translation
 * key and the name, with | and : between them, and a player may type either
 * character. The translator also has characters of its own: it would escape
 * an apostrophe for HTML, though React does that itself, and it reads {{ }}
 * and $t( ) as instructions.
 *
 * For every name and every way to call something off (a no to the ritual,
 * cancelling the Guns Stash, the Cult Cabin Search or the role selection,
 * and leaving while one waits), in English and Finnish, the phone's text is
 * the language's sentence with the name exactly as the player typed it.
 * Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: a cancel
 * message shows the full name, whatever characters it contains. For every
 * reason that names nobody, the text is its translation.
 *
 * The model is the sentence with the name put in. Names are any code points,
 * up to the twenty characters the profile editor allows, mixed with the
 * separators and the translator's own marks. The driver has the real game
 * cancel and translates with the app's own i18next settings.
 *
 * Limits: the pages that draw the text are not rendered. Lone surrogates are
 * left out: a keyboard types whole characters.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { createActor } from "xstate";
import i18next from "../../app/i18n/i18next";
import { messageText } from "../../app/utils/message-text";
import { gameMachine } from "../machine/gameMachine";
import { calibration, check, histories, id, join } from "./voyage";

const WAYS = ["ritual", "stash", "search", "picks", "clash"] as const;
const LANGUAGES = ["en", "fi"] as const;
const arbitrary = fc.record({
  way: fc.constantFrom(...WAYS),
  leaves: fc.boolean(),
  language: fc.constantFrom(...LANGUAGES),
  name: fc.string({
    unit: fc.oneof(
      fc.constantFrom("|", ":", "&", "'", "<", "$", "{", "}", "$t(", "a", " "),
      fc.string({ unit: "binary", minLength: 1, maxLength: 1 }),
    ),
    maxLength: 20,
    size: "max",
  }),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;

const plain = { way: "ritual", leaves: false, language: "en" } as const;
const cases: Record<string, History> = {
  bar: { ...plain, name: "a|a" },
  colon: { ...plain, name: "a: a", way: "stash" },
  smile: { ...plain, name: ":|", way: "search", language: "fi" },
  html: { ...plain, name: "a'a & <a", way: "picks" },
  marks: { ...plain, name: "{{a}}$t(a", leaves: true },
  nobody: { ...plain, name: "a", way: "clash" },
  "left the picking": { ...plain, name: "a", way: "picks", leaves: true },
};

// The sentences, as the two languages write them.
const cancelled = {
  en: (name: string) => `Cancelled by ${name}`,
  fi: (name: string) => `${name} peruutti toiminnon`,
};
const clash = {
  en: "Invalid role distribution: Must have exactly one Captain, one Navigator, and one Lieutenant.",
  fi: "Henkilöstön roolijako on virheellinen: Pitää olla täsmälleen yksi kapteeni, yksi navigaattori ja yksi luutnantti.",
};

oracleProperty<History, string[]>({
  id: "message-name",
  owns: [
    "app/utils/message-text.ts",
    "party/machine/gameMachine.ts#leavePicks",
  ],
  law: {
    statement:
      "For every name and every way a player calls something off, the phone's text is the language's sentence with the name exactly as typed; a reason that names nobody is its translation.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-24: a cancel message shows the full name, whatever characters it contains. app/i18n/locales, actions.cancelledByPlayer.",
    limits:
      "English and Finnish. The pages that draw the text are not rendered. Names hold no lone surrogates.",
  },
  histories: histories(arbitrary, cases),
  reached: ({ way, leaves, name }) => {
    if (way === "clash") return ["nobody"];
    return [
      name.includes("|") && "bar",
      name.includes(":") && "colon",
      /[|:]{2}/.test(name) && "smile",
      /[&'<]/.test(name) && "html",
      /\{\{|\$t\(/.test(name) && "marks",
      way === "picks" && leaves && "left the picking",
    ].filter((s) => s !== false);
  },
  model: ({ way, language, name }) => [
    way === "clash" ? clash[language] : cancelled[language](name),
  ],
  driver({ way, leaves, language, name }, observe) {
    const actor = createActor(gameMachine);
    actor.subscribe({ error: (error) => observe("error", String(error)) });
    try {
      actor.start();
      actor.send({ ...join(id(0)), type: "CREATE_LOBBY", code: "TEST" });
      for (let i = 1; i < 5; i++)
        actor.send({ ...join(id(i)), ...(i === 1 && { playerName: name }) });
      if (way === "picks")
        actor.send({
          type: "SET_ROLE_DISTRIBUTION_MODE",
          playerId: id(0),
          mode: "manual",
        });
      actor.send({ type: "START_GAME", playerId: id(0) });
      const playerId = id(1);
      const leave = () => actor.send({ type: "LEAVE_LOBBY", playerId });
      const reason = () => {
        const c = actor.getSnapshot().context;
        const status = {
          ritual: c.conversionStatus,
          stash: c.gunsStashStatus,
          search: c.cabinSearchStatus,
          clash: c.cabinSearchStatus,
          picks: c.roleSelectionStatus,
        }[way];
        return status?.cancellationReason ?? "no reason";
      };
      if (way === "ritual") {
        actor.send({ type: "START_CONVERSION", initiatorId: id(0) });
        if (leaves) leave();
        else
          actor.send({ type: "RESPOND_CONVERSION", playerId, accept: false });
      } else if (way === "stash") {
        actor.send({ type: "START_CULT_GUNS_STASH", initiatorId: id(0) });
        if (leaves) leave();
        else actor.send({ type: "CANCEL_CULT_GUNS_STASH", playerId });
      } else if (way === "picks") {
        if (leaves) leave();
        else actor.send({ type: "CANCEL_ROLE_SELECTION", playerId });
      } else {
        actor.send({ type: "START_CULT_CABIN_SEARCH", initiatorId: id(0) });
        if (way === "clash")
          for (const who of [id(0), playerId])
            actor.send({
              type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
              playerId: who,
              role: "CAPTAIN",
            });
        else if (leaves) leave();
        else actor.send({ type: "CANCEL_CULT_CABIN_SEARCH", playerId });
      }
      observe("text", messageText(reason(), i18next.getFixedT(language)));
    } catch (error) {
      observe("error", String(error));
    } finally {
      actor.stop();
    }
  },
  check: (_, trace, expected) => check("message-name", trace, "text", expected),
  calibrations: calibration("message-name", "colon", "text", "Cancelled by a"),
});
