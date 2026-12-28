/**
 * This oracle owns what the reader of a player's feedback gets: the words the
 * player typed, in an email. It is checked on the email as a mail program
 * shows it, and owns `POST` in app/api/feedback/route.ts.
 *
 * ```ts
 * send("It broke when players<five") // → the email says "It broke when players<five"
 * send("one\n\n  two") // → the same lines and spaces
 * send("Hi") // → an error for the player, when the mail service takes no email
 * ```
 *
 * What does "players<five and guns>2" look like in an email? As HTML, the part
 * from < to > is a tag, which a mail program hides; "&copy;" becomes a ©, two
 * spaces become one, and a stranger's own headings and pictures are drawn.
 *
 * For every feedback message a player sends, the email shows the text exactly
 * as they typed it. Decision by Tuomas Ukkola (GitHub toumas), 2026-12-28.
 *
 * The model is what was typed. The driver types it into the app's own window,
 * hands what the window sends to the real route, and catches the email on its
 * way to the mail service. It shows the email as a mail program does: the
 * HTML part if there is one, else the text as it is. The player's address and
 * the state of the game stand under the message, after its last empty line,
 * so what they say cannot pass for the player's words. The player is told
 * that it arrived exactly when the service took it; otherwise the server's
 * log says why.
 *
 * Limits: a message of spaces alone cannot be sent. The mail service and the
 * reader's mail program are stand-ins. Lone surrogates are left out: a
 * keyboard types whole characters.
 */
import { oracleProperty } from "@tanstack/oracles";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import * as fc from "fast-check";
import { createElement } from "react";
import { vi } from "vitest";
import { FeedbackModal } from "../../app/components/FeedbackModal";
import type { AnonymizedGameState } from "../../app/utils/anonymize-game-state";
import { calibration, check } from "./parts";

const LAW = "feedback-text";
const READER = "reader@example.com";

vi.mock("next/navigation", () => ({ useParams: () => ({ lng: "en" }) }));
vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_none";
});
const { POST } = await import("../../app/api/feedback/route");

// --- Histories --------------------------------------------------------------

const piece = fc.oneof(
  fc.constantFrom("<", ">", "&", "&amp;", "<b>", "</div>", '"', "'", "$&"),
  fc.constantFrom(" ", "  ", "\n", "\n\n", "-- ", "Email:", "guns", "5"),
  fc
    .string({ unit: "grapheme", minLength: 1, maxLength: 4 })
    .filter((s) => !s.includes("\r")),
);
const arbitrary = fc.record({
  message: fc.string({ unit: piece, minLength: 1, maxLength: 12, size: "max" }),
  email: fc.option(
    fc.string({
      unit: fc.constantFrom("a", "5", ".", "&", "'", "+", "$", "{", "`"),
      minLength: 1,
      maxLength: 6,
    }),
  ),
  /** The number of players in the lobby it is sent from, if any. */
  players: fc.option(fc.integer({ min: 1, max: 11 })),
  service: fc.constantFrom("takes it", "refuses", "is down", "has no reader"),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;
const says = (message: string): History => ({
  message,
  email: null,
  players: null,
  service: "takes it",
});
const cases: Record<string, History> = {
  plain: says("guns"),
  tag: says("5<b>5"),
  entity: says("5&amp;5"),
  lines: says("5\n\n5"),
  spaces: says("5  5"),
  "ends in lines": says("5\n\n"),
  address: { ...says("5"), email: "a&'" },
  game: { ...says("5"), players: 5 },
  blank: says("  \n"),
  refused: { ...says("5"), service: "refuses" },
  down: { ...says("5"), service: "is down" },
  "no reader": { ...says("5"), service: "has no reader" },
};

// --- Model ------------------------------------------------------------------

type Outcome = {
  /** What the player reads. */
  told: "thanks" | "error" | "nothing";
  /** Whether the server's log says why. */
  isLogged: boolean;
  mail: {
    to: string;
    message: string;
    email: string;
    players: number | null;
  }[];
};
const model = ({ message, email, players, service }: History): Outcome => {
  if (message.trim() === "")
    return { told: "nothing", isLogged: false, mail: [] };
  if (service !== "takes it")
    return { told: "error", isLogged: true, mail: [] };
  return {
    told: "thanks",
    isLogged: false,
    mail: [
      {
        to: READER,
        message,
        email: email === null ? "Anonymous" : `${email}@example.com`,
        players,
      },
    ],
  };
};

// --- Driver -----------------------------------------------------------------

type Mail = {
  from?: string;
  to: string;
  subject?: string;
  html?: string;
  text?: string;
};
/** The email as its reader sees it. */
function read({ to, html, text = "" }: Mail) {
  let message: string;
  let rest: string;
  if (html) {
    const page = new DOMParser().parseFromString(html, "text/html");
    const see = (e: Element | null) =>
      (e?.innerHTML ?? "")
        .replace(/\s+/g, " ")
        .split("<br>")
        .map((line) => {
          const box = document.createElement("div");
          box.innerHTML = line;
          return box.textContent;
        })
        .join("\n")
        .trim();
    message = see(page.querySelector("div"));
    rest = [...page.querySelectorAll("p, pre")]
      .map((e) => e.textContent)
      .join("\n");
  } else {
    const end = text.lastIndexOf("\n\n");
    message = text.slice(0, end);
    rest = text.slice(end);
  }
  const state = rest.slice(rest.indexOf("{\n"), rest.lastIndexOf("}") + 1);
  return {
    to: String(to),
    message,
    email: /Email: (\S+)/.exec(rest)?.[1] ?? "none",
    players: /^\{\n[\s\S]*\}$/.test(state)
      ? (JSON.parse(state).players.length as number)
      : null,
  };
}

async function driver(h: History, observe: (c: string, v: unknown) => void) {
  const mail: ReturnType<typeof read>[] = [];
  const answer = (status: number, body: object) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  let route: Promise<unknown> = Promise.resolve();

  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/feedback") {
      const answered = POST(new Request("http://localhost/api/feedback", init));
      route = answered.catch((error) => observe("error", String(error)));
      return answered;
    }
    if (h.service === "is down") throw new TypeError("fetch failed");
    const sent: Mail = JSON.parse(String(init.body));
    // The service sends nothing without a sender, a reader and a subject.
    const isWhole = sent.from && String(sent.to ?? "") && sent.subject;
    if (h.service === "refuses" || !isWhole)
      return answer(422, { name: "validation_error", message: "No" });
    mail.push(read(sent));
    return answer(200, { id: "1" });
  });
  vi.stubEnv("FEEDBACK_EMAIL", h.service === "has no reader" ? "" : READER);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const state =
    h.players === null
      ? null
      : ({
          code: "AAAAAA",
          players: Array.from({ length: h.players }, () => ({})),
        } as unknown as AnonymizedGameState);
  try {
    const { container } = render(
      createElement(FeedbackModal, {
        isOpen: true,
        onClose() {},
        anonymizedGameState: state,
      }),
    );
    const type = (selector: string, value: string) =>
      fireEvent.change(document.querySelector(selector) as Element, {
        target: { value },
      });
    type("#message", h.message);
    if (h.email !== null) type("#email", `${h.email}@example.com`);
    await act(async () => {
      fireEvent.click(
        document.querySelector("button[type=submit]") as HTMLButtonElement,
      );
    });
    // The page draws the answer once it has read it.
    await act(async () => void (await route));
    await act(async () => {});
    const text = (container.ownerDocument.body.textContent ?? "").trim();
    observe("outcome", {
      told: text.includes("Thanks for your feedback")
        ? "thanks"
        : text.includes("Failed to send feedback")
          ? "error"
          : "nothing",
      isLogged: log.mock.calls.length > 0,
      mail,
    });
  } catch (error) {
    observe("error", String(error));
  } finally {
    cleanup();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  }
}

// --- Law --------------------------------------------------------------------

const statement =
  "For every feedback message a player sends, the email shows the text exactly as they typed it.";
oracleProperty<History, Outcome>({
  id: LAW,
  owns: ["app/api/feedback/route.ts"],
  law: {
    statement,
    authority: `Decision by Tuomas Ukkola (GitHub toumas), 2026-12-28: ${statement}`,
    limits:
      "A message of spaces alone cannot be sent. The mail service and the reader's mail program are stand-ins. No lone surrogates.",
  },
  histories: {
    arbitrary,
    runs: 100,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([name, value]) => ({
      name,
      enters: [name],
      build: () => value,
    })),
  },
  model,
  reached: ({ message, email, players, service }) => {
    if (message.trim() === "") return ["blank"];
    if (service === "refuses") return ["refused"];
    if (service === "is down") return ["down"];
    if (service === "has no reader") return ["no reader"];
    return [
      /^\w+$/.test(message) && "plain",
      /<\/?\w+>/.test(message) && "tag",
      /&\w+;/.test(message) && "entity",
      message.trim().includes("\n") && "lines",
      message.trim().includes("  ") && "spaces",
      message.endsWith("\n\n") && "ends in lines",
      email !== null && "address",
      players !== null && "game",
    ].filter((s) => s !== false);
  },
  driver,
  check: (_, trace, expected) => check(LAW, trace, "outcome", [expected]),
  calibrations: calibration(LAW, "tag", "outcome", {
    told: "thanks",
    isLogged: false,
    mail: [{ to: READER, message: "55", email: "Anonymous", players: null }],
  }),
});
