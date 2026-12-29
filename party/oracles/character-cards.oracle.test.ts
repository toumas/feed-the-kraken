/**
 * This oracle owns what players read in the Character Cards section of the
 * lobby and the game screen: every card's picture, name, time and effect while the section
 * is open, and no card while it is closed.
 *
 * ```ts
 * game("en") // → "Character Cards", and no card
 * tap(game("en")) // → 22 cards, such as Smuggler: its picture, "Before navigation cards are drawn:", and its effect
 * tap(lobby("fi")) // → the same cards and names, with the time and effect in Finnish
 * tap(tap(game("en"))) // → no card again
 * ```
 *
 * The Archivist and the Smuggler are used at the same time and begin with the
 * same sentence: "Choose a player who has been assigned the captain or
 * lieutenant role." Swap the two effects and the list still looks right, but
 * a player draws a third card where they should have drawn two new ones.
 *
 * A row joins three things that live apart: the card's time in the component,
 * its texts in each language's file, and its picture, whose address is made
 * from its name. The names are those printed on the cards, in every language.
 *
 * For every character card, in both languages, in the lobby and on the game
 * screen, the open section shows its picture, name, when it can be used and
 * its effect, and the closed section shows none of them. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-29.
 * Players may hold their cards before the voyage starts, so the lobby has the
 * section for its host and for the rest of the crew.
 * The section starts closed, and each tap on its heading opens or closes it.
 * The heading says which it is, to the eye with its arrow and to a screen
 * reader. The two lines on how to use the cards come and go with them.
 *
 * The model is the table of the 22 printed cards: when each is used, and the
 * file of its picture. The driver draws the real screen, reads the
 * section, and reads it again after each tap. It also looks for each picture's
 * file, since an address with no file behind it shows nothing.
 *
 * Limits: the table names the texts, not their words, so the wording is the
 * card's in English and the translators' in Finnish. The order of the cards is
 * free. What a picture shows is for a person to judge.
 */
import { existsSync } from "node:fs";
import { oracleProperty } from "@tanstack/oracles";
import { cleanup, fireEvent, render } from "@testing-library/react";
import * as fc from "fast-check";
import { createElement as h } from "react";
import { vi } from "vitest";
import { GameView } from "../../app/components/GameView";
import { LobbyView } from "../../app/components/LobbyView";
import en from "../../app/i18n/locales/en/common.json";
import fi from "../../app/i18n/locales/fi/common.json";
import type { LobbyState } from "../../app/types";
import { check, histories } from "./parts";

const LAW = "character-cards";

const page = vi.hoisted(() => ({ lng: "en" }));
vi.mock("next/navigation", () => ({
  useParams: () => page,
  useRouter: () => ({}),
  usePathname: () => "",
}));

// --- Histories --------------------------------------------------------------

const TEXTS = { en: en.characterCards, fi: fi.characterCards };
const SCREENS = ["game", "host's lobby", "guest's lobby"] as const;
interface Plan {
  screen: (typeof SCREENS)[number];
  lng: keyof typeof TEXTS;
  /** How many times the player taps the heading. */
  taps: number;
}
const plans = fc.record<Plan>({
  screen: fc.constantFrom(...SCREENS),
  lng: fc.constantFrom("en", "fi"),
  taps: fc.nat({ max: 4 }),
});
const cases: Record<string, Plan> = {
  "open en": { screen: "game", lng: "en", taps: 1 },
  "open fi": { screen: "game", lng: "fi", taps: 1 },
  "closed again": { screen: "game", lng: "en", taps: 2 },
  "host's lobby": { screen: "host's lobby", lng: "en", taps: 1 },
  "guest's lobby": { screen: "guest's lobby", lng: "fi", taps: 1 },
};

// --- Model ------------------------------------------------------------------

/** The printed cards by name: when each is used, and its picture's file. */
const CARDS = {
  Agitator: ["afterTeam", "agitator"],
  Archivist: ["beforeDraw", "archivist"],
  Bosun: ["beforeDraw", "bosun"],
  Captain: ["start", "captain"],
  "Chief Cook": ["afterTeam", "chief-cook"],
  Consultant: ["beforeTeam", "consultant"],
  "Debt Collector": ["afterTeam", "debt-collector"],
  Equalizer: ["afterTeam", "equalizer"],
  Gunslinger: ["always", "gunslinger"],
  Gunsmith: ["always", "gunsmith"],
  Herbalist: ["beforeTeam", "herbalist"],
  Instigator: ["afterGuns", "instigator"],
  Kleptomaniac: ["always", "kleptomaniac"],
  "Look-Out": ["always", "look-out"],
  "Master Strategist": ["afterGuns", "master-strategist"],
  Mentor: ["always", "mentor"],
  Minstrel: ["afterTeam", "minstrel"],
  Peacemaker: ["afterGuns", "peacemaker"],
  "Rabble-rouser": ["afterGuns", "rabble-rouser"],
  Smuggler: ["beforeDraw", "smuggler"],
  Spiritualist: ["yellowCard", "spiritualist"],
  Troublemaker: ["afterGuns", "troublemaker"],
} as const;
type Name = keyof typeof CARDS;
const NAMES = Object.keys(CARDS) as Name[];

interface Look {
  heading: string | null;
  /** What the heading says of the section: to a screen reader, to the eye. */
  open: [string | null, boolean];
  intro: string[];
  cards: {
    name: string | null;
    picture: string | null;
    found: boolean;
    texts: (string | null)[];
  }[];
}
const model = ({ lng, taps }: Plan): Look[] =>
  Array.from({ length: taps + 1 }, (_, tapped) => {
    const open = tapped % 2 === 1;
    const { title, howToUse, smallCrew, when, effects } = TEXTS[lng];
    return {
      heading: title,
      open: [String(open), open],
      intro: open ? [howToUse, smallCrew] : [],
      cards: (open ? NAMES : []).map((name) => ({
        name,
        picture: `/character-cards/${CARDS[name][1]}.webp`,
        found: true,
        texts: [when[CARDS[name][0]], effects[name]],
      })),
    };
  });

// --- Driver -----------------------------------------------------------------

const lobby = (status: LobbyState["status"]): LobbyState => ({
  code: "TEST",
  status,
  roleCounts: { SAILOR: 1, PIRATE: 1, CULT_LEADER: 0, CULTIST: 0 },
  players: ["me", "ann"].map((id) => ({
    id,
    name: id,
    photoUrl: null,
    isHost: id === "me",
    isOnline: true,
    isEliminated: false,
    isUnconvertible: false,
    notRole: null,
    hasTongue: true,
  })),
});
const nothing = () => {};
const game = () =>
  h(GameView, {
    lobby: lobby("PLAYING"),
    myRole: "SAILOR",
    myPlayerId: "me",
    onLeave: nothing,
    onStartConversion: nothing,
    onStartCabinSearch: nothing,
    onStartGunsStash: nothing,
    onOpenCabinSearch: nothing,
    onOpenFeedTheKraken: nothing,
    onOpenFlogging: nothing,
    onOpenOffWithTongue: nothing,
    onOpenDenial: nothing,
    onOpenResetGame: nothing,
    onOpenBackToLobby: nothing,
    onCancelRemovalRequest: nothing,
    onOpenFeedback: nothing,
  });
const inLobby = (myPlayerId: string) =>
  h(LobbyView, {
    lobby: lobby("WAITING"),
    myPlayerId,
    onUpdateProfile: () => true,
    onLeave: nothing,
    onStart: () => true,
    onAddBot: nothing,
    onKickPlayer: nothing,
    onSetRoleDistributionMode: nothing,
    onSetRoleCounts: () => true,
    onResetRoleCounts: nothing,
    onOpenFeedback: nothing,
    connectionStatus: "connected",
  });

const look = (section: Element | null): Look => {
  const heading = section?.querySelector("button");
  const arrow = heading?.querySelector(".lucide-chevron-down");
  return {
    heading: heading?.textContent ?? null,
    open: [
      heading?.getAttribute("aria-expanded") ?? null,
      arrow?.classList.contains("rotate-180") ?? false,
    ],
    intro: [...(section?.querySelectorAll("p") ?? [])].map(
      (p) => p.textContent ?? "",
    ),
    // By name, since the order is free.
    cards: [...(section?.querySelectorAll("dt") ?? [])]
      .map((dt) => {
        const picture =
          dt.parentElement?.querySelector("img")?.getAttribute("src") ?? null;
        return {
          name: dt.textContent,
          picture,
          found: picture !== null && existsSync(`public${picture}`),
          texts: [...(dt.parentElement?.querySelectorAll("dd") ?? [])]
            .filter((dd) => !dd.querySelector("img"))
            .map((dd) => dd.textContent),
        };
      })
      .sort((a, b) => ((a.name ?? "") < (b.name ?? "") ? -1 : 1)),
  };
};

function driver(
  { screen, lng, taps }: Plan,
  observe: (checkpoint: string, value: unknown) => void,
) {
  page.lng = lng;
  try {
    render(
      screen === "game"
        ? game()
        : inLobby(screen === "host's lobby" ? "me" : "ann"),
    );
    const section = document.querySelector('[data-testid="character-cards"]');
    observe("section", look(section));
    for (let i = 0; i < taps; i++) {
      const heading = section?.querySelector("button");
      if (heading) fireEvent.click(heading);
      observe("section", look(section));
    }
  } catch (error) {
    observe("error", String(error));
  } finally {
    cleanup();
  }
}

// --- Law --------------------------------------------------------------------

oracleProperty<Plan, Look[]>({
  id: LAW,
  owns: ["app/components/CharacterCards.tsx"],
  law: {
    statement:
      "For every character card, in both languages, in the lobby and on the game screen, the open section shows its picture, name, when it can be used and its effect, and the closed section shows none of them.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-29: the open section shows every character card's picture, name, time and effect in the page's language, and the closed section none of them, on the game screen and in the lobby.",
    limits:
      "The wording is the card's in English and the translators' in Finnish. The order of the cards is free. What a picture shows is for a person to judge.",
  },
  histories: histories(plans, cases),
  model,
  reached: ({ screen, lng, taps }) => [
    ...(taps > 0 && screen !== "game" ? [screen] : []),
    ...(taps > 0 ? [`open ${lng}`] : []),
    ...(taps > 1 ? ["closed again"] : []),
  ],
  driver,
  check: (_, trace, expected) => check(LAW, trace, "section", expected),
  calibrations: [
    {
      name: "the Smuggler with the effect of the Archivist",
      law: LAW,
      history: { constructed: "open en" },
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => {
          const seen = value as Look;
          return {
            checkpoint,
            value: {
              ...seen,
              cards: seen.cards.map((card) =>
                card.name === "Smuggler"
                  ? {
                      ...card,
                      texts: [card.texts[0], TEXTS.en.effects.Archivist],
                    }
                  : card,
              ),
            },
          };
        }),
    },
  ],
});
