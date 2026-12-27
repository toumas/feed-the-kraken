/**
 * This oracle owns the language of the app's own words: every text it writes
 * on a page is in that page's language, and a noun with a number takes the
 * form that number needs.
 *
 * ```ts
 * useT("common").t("lobby.status.connecting") // → "yhdistetään" on /fi/lobby, "connecting" on /en/lobby
 * t("cultGunsStash.distMore", { count: 2 }) // → "Distribute 2 more guns"
 * t("cultGunsStash.playerReceivedGuns", { count: 1 }) // → "1 ase" on /fi/game, "2 asetta" for two
 * ```
 *
 * How does a wrong text get through when both languages have every key? Some
 * words never were a key: a status of the program shown as it is. And a key
 * for the plural that the translator does not look for is no error either; it
 * takes the singular, for zero, two and three alike.
 *
 * For every text the app itself writes, it is in the page's language, with
 * the right form for its number. Decision by Tuomas Ukkola (GitHub toumas),
 * 2026-12-26.
 *
 * The model has the nouns written out by hand, in both languages, for each
 * number of guns. The driver walks the app's own pages in both languages,
 * with the real translator, screen by screen. It takes every text, title and
 * label it finds there, leaves out names, codes and numbers, and lists what
 * is not a text of that language.
 *
 * Limits: a text that both languages write alike belongs to either. Names,
 * and whether a translation is a good one, are not judged. The developers'
 * tools are in English.
 */
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import en from "../../app/i18n/locales/en/common.json";
import fi from "../../app/i18n/locales/fi/common.json";
import * as phone from "./phone";

const { ME, OTHERS, press, tell } = phone;
const CODE = "AAAAAA";
const LAW = "page-language";
type Lng = "en" | "fi";

// --- Histories --------------------------------------------------------------

const SCENES = [
  "home",
  "connecting",
  "lobby",
  "offline",
  "picking",
  "voyage",
  "dialogs",
  "actions",
  "asked",
  "refused",
  "ritual",
  "inspection",
  "ready twice",
  "no guns",
  "one gun",
  "two guns",
  "three guns",
  "feeding",
] as const;
type Scene = (typeof SCENES)[number];
type History = `${Lng} ${Scene}`;
const all = (["en", "fi"] as const).flatMap((lng) =>
  SCENES.map((scene): History => `${lng} ${scene}`),
);

// --- Model ------------------------------------------------------------------

/** What is left to hand out, and what the player who got them has. */
const NOUNS: Record<Lng, Record<number, [string, string | null]>> = {
  en: {
    0: ["Distribute 3 more guns", null],
    1: ["Distribute 2 more guns", "1 gun"],
    2: ["Distribute 1 more gun", "2 guns"],
    3: ["Distribution complete. Waiting for timer...", "3 guns"],
  },
  fi: {
    0: ["Jaa vielä 3 asetta", null],
    1: ["Jaa vielä 2 asetta", "1 ase"],
    2: ["Jaa vielä 1 ase", "2 asetta"],
    3: ["Jakelu valmis. Odotetaan ajastinta...", "3 asetta"],
  },
};
const GUNS = ["no guns", "one gun", "two guns", "three guns"];
function model(history: History) {
  const lng = history.slice(0, 2) as Lng;
  const guns = GUNS.indexOf(history.slice(3));
  return guns < 0 ? [] : NOUNS[lng][guns];
}

// --- Driver -----------------------------------------------------------------

type Texts = { [key: string]: string | Texts };
const leaves = (texts: Texts): string[] =>
  Object.values(texts).flatMap((x) =>
    typeof x === "string" ? [x] : leaves(x),
  );
/** Each text as a pattern in which a parameter may be anything. */
const patterns = (texts: Texts) =>
  leaves(texts)
    .filter((text) => !/^\W*\{\{\w+\}\}\W*$/.test(text))
    .map(
      (text) =>
        new RegExp(
          `^${text
            .split(/\{\{\w+\}\}/)
            .map((part) => part.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join(".*")}$`,
          "s",
        ),
    );
const TEXTS = { en: patterns(en), fi: patterns(fi) };
/** Names, codes, numbers and clocks, and the languages' own names. */
const FREE =
  /^(?:[^\p{L}]*|\d+ ?s|[A-D]\.|(?:Player p\d|Mia|AAAAAA|Suomi|English|FI|EN)(?:[^\p{L}].*)?)$/u;
function isKnown(lng: Lng, text: string): boolean {
  const whole = text.trim();
  if (FREE.test(whole) || TEXTS[lng].some((p) => p.test(whole))) return true;
  // Two texts in one element, as "Title (used)" and "Status: connected".
  for (const cut of whole.matchAll(/: | \(|[.] ?|\) ?| /g)) {
    const head = whole.slice(0, cut.index + (cut[0][0] === "." ? 1 : 0));
    const tail = whole.slice(cut.index + cut[0].length);
    if (
      head &&
      tail &&
      (FREE.test(head) || TEXTS[lng].some((p) => p.test(head))) &&
      isKnown(lng, tail.replace(/\)$/, ""))
    )
      return true;
  }
  return false;
}

function driver(history: History, observe: (c: string, v: unknown) => void) {
  const lng = history.slice(0, 2) as Lng;
  const scene = history.slice(3) as Scene;
  const T = { en, fi }[lng];
  return phone.withPhone([CODE], observe, async () => {
    const foreign = new Set<string>();
    const read = () => {
      const labels = phone
        .shown("[title],[aria-label],[placeholder],[alt]")
        .flatMap((e) =>
          ["title", "aria-label", "placeholder", "alt"].map(
            (name) => e.getAttribute(name) ?? "",
          ),
        );
      const own = phone
        .shown("*")
        .flatMap((e) =>
          e.tagName !== "STYLE" &&
          [...e.childNodes].some((n) => n.nodeType === 3)
            ? [e.textContent ?? ""]
            : [],
        );
      for (const text of [...own, ...labels])
        if (!isKnown(lng, text)) foreign.add(text.trim());
    };
    const go = async (...names: string[]) => {
      for (const name of names) {
        await press(name);
        read();
      }
    };
    const host = (message: phone.Message) => tell(CODE, "p0", message);
    const everyone = async (message: (i: number) => phone.Message) => {
      for (const [i, id] of OTHERS.entries()) await tell(CODE, id, message(i));
    };
    const join = async () => {
      await phone.load(`/${lng}/identify?next=join&code=${CODE}`);
      read();
      await press(T.profile.saveProfile);
    };
    /** A voyage dealt by hand, whose Cult Leader I may be. */
    const sail = async (leads = false) => {
      await host({ type: "SET_ROLE_DISTRIBUTION_MODE", mode: "manual" });
      await host({ type: "START_GAME" });
      read();
      const deal = ["SAILOR", "SAILOR", "PIRATE", "PIRATE"];
      for (const [i, role] of [
        ...deal,
        leads ? "SAILOR" : "CULT_LEADER",
      ].entries()) {
        await tell(CODE, OTHERS[i], { type: "SELECT_ROLE", role });
        await tell(CODE, OTHERS[i], { type: "CONFIRM_ROLE" });
      }
      const mine = leads ? T.roles.CULT_LEADER : T.roles.SAILOR;
      await press(new RegExp(`^${mine}`));
      read();
      await go(T.actions.confirm, T.captainAnnouncement.ok);
    };
    const stash = async () => {
      await sail(true);
      await go(T.cultGunsStash.title);
    };
    const guns = (count: number) => async () => {
      await stash();
      await everyone(() => ({ type: "CONFIRM_CULT_GUNS_STASH_READY" }));
      for (let i = 0; i < count; i++) {
        const [more] = phone
          .shown("button")
          .filter((b) => b.className.includes("bg-amber-700"));
        await phone.tap(more);
      }
      read();
      const left = phone
        .texts()
        .find(
          (x) =>
            x === T.cultGunsStash.distComplete ||
            /^(?:Distribute \d more|Jaa vielä)/.test(x),
        );
      await phone.pass(31_000);
      read();
      // The table hands out what the leader kept, after the leader's own.
      const [got] = phone.texts().filter((x) => /^\d (?:gun|ase)/.test(x));
      observe("guns", left ?? null);
      observe("guns", count ? got : null);
    };
    const scenes: Record<Scene, () => Promise<void>> = {
      home: async () => {
        await phone.load(`/${lng}/`);
        read();
      },
      connecting: async () => {
        await phone.load(`/${lng}/identify?next=join&code=${CODE}`);
        await press(T.profile.saveProfile, undefined, 0);
        read();
        await phone.drop();
        read();
        await phone.pass(2000);
        read();
      },
      lobby: async () => {
        for (const id of OTHERS.slice(1))
          await tell(CODE, id, { type: "LEAVE_LOBBY" });
        await join();
        read();
        await go(T.lobby.showQRCode);
        await phone.load(window.location.pathname);
        await host({ type: "LEAVE_LOBBY" });
        read();
        await go(T.lobby.startVoyage, T.lobby.manual, T.lobby.edit);
        await phone.type('input[type="number"]', "9");
        read();
      },
      offline: async () => {
        await join();
        await phone.lose(CODE, "p1");
        read();
        await phone.drop();
        read();
      },
      picking: async () => {
        await join();
        await host({ type: "SET_ROLE_DISTRIBUTION_MODE", mode: "manual" });
        await host({ type: "START_GAME" });
        read();
        await press(new RegExp(`^${T.roles.SAILOR}`));
        await go(T.actions.confirm);
        await tell(CODE, "p3", { type: "CANCEL_ROLE_SELECTION" });
        read();
      },
      voyage: async () => {
        await join();
        await sail();
        for (let i = 0; i < 5; i++) await press(T.roleReveal.instruction);
        read();
        await go(T.roleReveal.close);
        await press(new RegExp(`^${T.game.teamComposition.title}`));
        read();
      },
      dialogs: async () => {
        await join();
        await sail();
        await go(T.game.endSession, T.game.stay);
        // The next player hosts, and I am the last in line: all others go
        // offline first.
        for (const id of OTHERS.slice(1)) await phone.lose(CODE, id);
        await host({ type: "LEAVE_LOBBY" });
        read();
        await go(T.game.resetGame);
        await go(T.actions.cancel, T.game.backToLobby, T.actions.cancel);
        await go(T.feedback.title);
      },
      actions: async () => {
        await join();
        await sail();
        const { cancelRequest } = T.actions;
        for (const [title, submit, cancel] of [
          [
            T.cabinSearch.title,
            T.cabinSearch.confirmSearch,
            T.cabinSearch.cancelSearch,
          ],
          [T.flogging.title, T.flogging.flogPlayer, cancelRequest],
          [T.feedTheKraken.title, T.feedTheKraken.submit, cancelRequest],
          [T.offWithTongue.title, T.offWithTongue.silenceSailor, cancelRequest],
        ]) {
          await go(title, submit);
          await phone.pick("p1");
          await go(submit, cancel);
        }
        await go(T.denial.title);
      },
      asked: async () => {
        await join();
        await sail();
        for (const [type, answer] of [
          ["CABIN_SEARCH_REQUEST", T.actions.deny],
          ["FLOGGING_REQUEST", T.actions.deny],
          ["OFF_WITH_TONGUE_REQUEST", T.actions.allow],
          ["FEED_THE_KRAKEN_REQUEST", T.feedTheKraken.acceptFate],
        ]) {
          await host({ type, targetPlayerId: ME });
          read();
          await go(answer);
        }
        await go(T.actions.done, T.flogging.title);
      },
      refused: async () => {
        await join();
        await sail();
        await go(T.flogging.title);
        await phone.pick("p1");
        await go(T.flogging.flogPlayer);
        await tell(CODE, "p1", {
          type: "FLOGGING_CONFIRMATION_RESPONSE",
          hostId: ME,
          confirmed: false,
        });
        read();
        await go(T.actions.cancel);
        await host({ type: "CABIN_SEARCH_REQUEST", targetPlayerId: "p2" });
        await go(T.flogging.title);
        await phone.pick("p1");
        await go(T.flogging.flogPlayer);
      },
      ritual: async () => {
        await join();
        await sail();
        await host({ type: "START_CONVERSION", initiatorId: "p0" });
        read();
        await everyone(() => ({ type: "RESPOND_CONVERSION", accept: true }));
        await go(T.actions.accepted);
        await phone.pass(31_000);
        read();
        await go(T.conversion.returnToShip);
        await host({ type: "START_CONVERSION", initiatorId: "p0" });
        await tell(CODE, "p1", { type: "RESPOND_CONVERSION", accept: false });
        read();
      },
      inspection: async () => {
        await join();
        await sail(true);
        await go(T.cabinSearch.cultTitle);
        await everyone((i) => ({
          type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
          role: ["CAPTAIN", "NAVIGATOR", "LIEUTENANT"][i] ?? "CREW",
        }));
        read();
        await go(T.cabinSearch.crew);
        await phone.pass(31_000);
        read();
      },
      "ready twice": async () => {
        await join();
        await stash();
        await go(T.actions.accepted);
        await tell(CODE, "p1", { type: "CANCEL_CULT_GUNS_STASH" });
        read();
      },
      "no guns": async () => {
        await join();
        await guns(0)();
      },
      "one gun": async () => {
        await join();
        await guns(1)();
      },
      "two guns": async () => {
        await join();
        await guns(2)();
      },
      "three guns": async () => {
        await join();
        await guns(3)();
      },
      feeding: async () => {
        await join();
        await sail();
        for (const target of ["p1", "p4"]) {
          await host({
            type: "FEED_THE_KRAKEN_REQUEST",
            targetPlayerId: target,
          });
          await tell(CODE, target, {
            type: "FEED_THE_KRAKEN_RESPONSE",
            captainId: "p0",
            confirmed: true,
          });
          read();
          await go(T.actions.done);
        }
        await go(T.flogging.title);
      },
    };
    await scenes[scene]();
    observe("foreign", [...foreign]);
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, (string | null)[]>({
  id: LAW,
  owns: ["app/i18n/client.ts#useT"],
  law: {
    statement:
      "For every text the app itself writes, it is in the page's language, with the right form for its number.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: every text the app itself writes is in the page's language, with the right form for its number.",
    limits:
      "Names and the quality of a translation are not judged. A text both languages write alike belongs to either. The developers' tools are in English.",
  },
  histories: { enumerated: all, states: all, measured: [] },
  label: (history) => history,
  model,
  reached: (history) => [history],
  driver,
  check: (_, trace, guns) => {
    const seen = (c: string) =>
      trace.filter((x) => x.checkpoint === c).map((x) => x.value);
    return (
      differs("error", LAW, seen("error"), []) ??
      differs("foreign", LAW, seen("foreign"), [[]]) ??
      differs("guns", LAW, seen("guns"), guns) ??
      pass
    );
  },
  calibrations: [
    {
      name: "an English word on a Finnish page",
      law: LAW,
      history: { enumerated: all.indexOf("fi home") },
      corrupt: () => [{ checkpoint: "foreign", value: ["connecting"] }],
    },
  ],
});
