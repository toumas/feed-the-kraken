/**
 * This oracle owns what a player reads on their own role card on the game
 * screen: their role's icon, name and goal, and none of them before the card
 * is open.
 *
 * ```ts
 * open(card("PIRATE", "en")) // → a skull, "Pirate", "Steer the ship to red area."
 * open(card("PIRATE", "fi")) // → a skull, "Merirosvo", and the same goal in Finnish
 * card("PIRATE", "en") // → "Role Hidden", and nothing about pirates
 * ```
 *
 * The Cult Leader and a Cultist share an icon, and both sail to yellow. So
 * a card that mixes them up looks right at a glance, and sends a Cultist to
 * the Kraken in place of their leader.
 *
 * For every role, in both languages, the open card shows that role's icon,
 * name and goal, and the hidden card shows none of them. GameView.test.tsx,
 * "renders role information after reveal"; decision by Tuomas Ukkola (GitHub
 * toumas), 2026-12-26.
 *
 * The model is the table of roles: which icon, in which colour, and which
 * texts of the page's language. The driver draws the real game screen, reads the card, opens it
 * with five taps, and reads it again. The role can change between two looks,
 * as it does for a player whom the cult converts, card open or not.
 *
 * Limits: the wording is the translators' to choose, so the table names the
 * texts, not their words. The crew under the card is another promise.
 */
import { oracleProperty } from "@tanstack/oracles";
import { cleanup, fireEvent, render } from "@testing-library/react";
import * as fc from "fast-check";
import { createElement as h } from "react";
import { vi } from "vitest";
import { GameView } from "../../app/components/GameView";
import en from "../../app/i18n/locales/en/common.json";
import fi from "../../app/i18n/locales/fi/common.json";
import type { LobbyState, Role } from "../../app/types";
import { calibration, check, histories } from "./parts";

const LAW = "role-card-content";

const page = vi.hoisted(() => ({ lng: "en" }));
vi.mock("next/navigation", () => ({
  useParams: () => page,
  useRouter: () => ({}),
  usePathname: () => "",
}));

// --- Histories --------------------------------------------------------------

const ROLES = ["SAILOR", "PIRATE", "CULT_LEADER", "CULTIST"] as const;
const TEXTS = { en, fi };
interface Plan {
  lng: keyof typeof TEXTS;
  /** The player's role, one look after the other. */
  roles: Role[];
}
const plans = fc.record<Plan>({
  lng: fc.constantFrom("en", "fi"),
  roles: fc.array(fc.constantFrom<Role>(...ROLES), {
    minLength: 1,
    maxLength: 4,
  }),
});
const cases: Record<string, Plan> = Object.fromEntries(
  (["en", "fi"] as const).flatMap((lng) =>
    ROLES.map((role) => [`${role} ${lng}`, { lng, roles: [role] }]),
  ),
);

// --- Model ------------------------------------------------------------------

// The eyes differ in colour alone.
const ICONS = {
  SAILOR: ["anchor", "cyan"],
  PIRATE: ["skull", "red"],
  CULT_LEADER: ["eye", "amber"],
  CULTIST: ["eye", "green"],
};
const model = ({ lng, roles }: Plan) => [
  {
    icon: [null, null],
    ink: null,
    name: null,
    goal: null,
    leaked: [],
    hidden: [TEXTS[lng].roleReveal.hidden, TEXTS[lng].roleReveal.warning],
  },
  ...roles.map((role) => ({
    icon: ICONS[role] as (string | null)[],
    ink: ICONS[role][1] as string | null,
    name: TEXTS[lng].roles[role],
    goal: TEXTS[lng].roles[`${role}_DESC`],
    leaked: [],
    hidden: [] as string[],
  })),
];

// --- Driver -----------------------------------------------------------------

const lobby: LobbyState = {
  code: "TEST",
  status: "PLAYING",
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
};
const nothing = () => {};
const INK = /text-(\w+)-500/;
const read = (e: Element | null | undefined, what: RegExp) =>
  e?.getAttribute("class")?.match(what)?.[1] ?? null;
const screen = (myRole: Role) =>
  h(GameView, {
    lobby,
    myRole,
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
function driver(
  { lng, roles }: Plan,
  observe: (checkpoint: string, value: unknown) => void,
) {
  page.lng = lng;
  try {
    const view = render(screen(roles[0]));
    const look = () => {
      const icon = document.querySelector('[data-testid="role-icon"]');
      const goal = document.querySelector('[data-testid="role-description"]');
      const svg = icon?.querySelector("svg");
      const card = icon?.parentElement;
      const text = document.body.textContent ?? "";
      observe("card", {
        icon: [read(svg, /lucide-(\w+)/), read(svg, INK)],
        ink: read(card?.querySelector("h2"), INK),
        name: card?.querySelector("h2")?.textContent ?? null,
        goal: goal?.textContent ?? null,
        // Any role's goal that the page shows outside an open card.
        leaked: goal
          ? []
          : ROLES.map((role) => TEXTS[lng].roles[`${role}_DESC`]).filter((t) =>
              text.includes(t),
            ),
        hidden: ["hidden", "warning"]
          .map((key) => TEXTS[lng].roleReveal[key as "hidden"])
          .filter((t) => text.includes(t)),
      });
    };
    look();
    const tap = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(TEXTS[lng].roleReveal.instruction),
    );
    for (let i = 0; i < 5 && tap; i++) fireEvent.click(tap);
    for (const role of roles) {
      view.rerender(screen(role));
      look();
    }
  } catch (error) {
    observe("error", String(error));
  } finally {
    cleanup();
  }
}

// --- Law --------------------------------------------------------------------

oracleProperty<Plan, ReturnType<typeof model>>({
  id: LAW,
  owns: [
    "app/components/GameView.tsx#getRoleDetails",
    "app/utils/role-utils.ts#getRoleColor",
    "app/components/RoleReveal.tsx#Hidden",
    "app/components/RoleReveal.tsx#Revealed",
    "app/components/RoleReveal.tsx#Icon",
    "app/components/RoleReveal.tsx#Title",
    "app/components/RoleReveal.tsx#Description",
  ],
  law: {
    statement:
      "For every role, in both languages, the open card shows that role's icon, name and goal, and the hidden card shows none of them.",
    authority:
      "app/components/GameView.test.tsx: \"renders role information after reveal\"; Decision by Tuomas Ukkola (GitHub toumas), 2026-12-26: the open card shows the role's icon, name and goal in the page's language, and the hidden card none of them.",
    limits:
      "The wording is the translators' to choose. The crew under the card is another promise.",
  },
  histories: histories(plans, cases),
  model,
  reached: ({ lng, roles }) => roles.map((role) => `${role} ${lng}`),
  driver,
  check: (_, trace, expected) => check(LAW, trace, "card", expected),
  calibrations: calibration(LAW, "CULTIST en", "card", {
    icon: ["eye", "amber"],
    ink: "amber",
    name: en.roles.CULT_LEADER,
    goal: en.roles.CULT_LEADER_DESC,
    leaked: [],
    hidden: [],
  }),
});
