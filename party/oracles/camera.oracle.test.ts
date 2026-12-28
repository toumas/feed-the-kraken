/**
 * This oracle owns what a player reads when the camera does not open for their
 * photo: what went wrong.
 *
 * ```ts
 * tap("Open Camera") // → the camera
 * tap("Open Camera") // → "Camera access denied. ...", when the player or the browser said no
 * tap("Open Camera") // → "No camera was found. ...", when there is none
 * tap("Open Camera") // → "The camera could not start. ...", when another app has it
 * ```
 *
 * Why does the reason matter? Nobody gets into a lobby without a photo. A
 * player whose camera was busy in another app was sent to the browser's
 * settings, where access was allowed all along.
 *
 * For every camera failure, the player is told what went wrong: access was
 * denied, there is no camera, or the camera couldn't start. Decision by Tuomas
 * Ukkola (GitHub toumas), 2026-12-28.
 *
 * The page asks for the camera twice: at the tap, and again to show what it
 * sees. Either may fail. The model reads the browser's own error, by the names
 * the Media Capture standard gives them: NotAllowedError and SecurityError are
 * a no, NotFoundError is no camera, and with any other there was a camera that
 * did not start. A page without HTTPS, and a browser that offers no camera to
 * pages, have their own words. The driver plays the browser on the real
 * profile page and in the lobby's editor, in both languages, with a camera that
 * serves one use at a time, and reads the page after every try.
 *
 * Limits: the browser's error decides the reason, also where a browser gives
 * the wrong one. A camera that stops once it is open is not judged.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { giveCamera } from "./camera";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const LAW = "camera";
const CODE = "AAAAAA";

// --- Histories --------------------------------------------------------------

const ERRORS = [
  "NotAllowedError",
  "SecurityError",
  "NotFoundError",
  "NotReadableError",
  "OverconstrainedError",
  "AbortError",
  "InvalidStateError",
] as const;
type Browser =
  | "works"
  | "no HTTPS"
  | "no support"
  /** It fails at the tap, or only once the page shows the camera. */
  | { error: (typeof ERRORS)[number]; at: "tap" | "view" };
interface History {
  lng: "en" | "fi";
  where: "profile page" | "lobby";
  tries: Browser[];
}
const arbitrary: fc.Arbitrary<History> = fc.record({
  lng: fc.constantFrom("en", "fi"),
  where: fc.constantFrom("profile page", "lobby"),
  tries: fc.array(
    fc.oneof(
      {
        weight: 1,
        arbitrary: fc.constantFrom("works", "no HTTPS", "no support"),
      },
      {
        weight: 2,
        arbitrary: fc.record({
          error: fc.constantFrom(...ERRORS),
          at: fc.constantFrom("tap", "view"),
        }),
      },
    ),
    { minLength: 1, maxLength: 4 },
  ) as fc.Arbitrary<Browser[]>,
});
const plain: History = { lng: "en", where: "profile page", tries: ["works"] };
const cases: Record<string, History> = {
  opens: plain,
  "opens after a failure": {
    ...plain,
    tries: [{ error: "NotReadableError", at: "tap" }, "works"],
  },
  "no HTTPS": { ...plain, tries: ["no HTTPS"] },
  "no support": { ...plain, tries: ["no support"] },
  ...Object.fromEntries(
    ERRORS.flatMap((error) =>
      (["tap", "view"] as const).map((at) => [
        `${error} at the ${at}`,
        { ...plain, tries: [{ error, at }] },
      ]),
    ),
  ),
};
function reached({ tries }: History) {
  const states = tries.map((browser) =>
    typeof browser === "string"
      ? browser === "works"
        ? "opens"
        : browser
      : `${browser.error} at the ${browser.at}`,
  );
  if (
    tries.some(
      (browser, i) => i && browser === "works" && tries[i - 1] !== "works",
    )
  )
    states.push("opens after a failure");
  return [...new Set(states)];
}

// --- Model ------------------------------------------------------------------

type Reason = "denied" | "none" | "not started" | "no HTTPS" | "no support";
interface Look {
  isOpen: boolean;
  told: Reason[];
}
const MEANS: Record<(typeof ERRORS)[number], Reason> = {
  NotAllowedError: "denied",
  SecurityError: "denied",
  NotFoundError: "none",
  NotReadableError: "not started",
  OverconstrainedError: "not started",
  AbortError: "not started",
  InvalidStateError: "not started",
};
const model = ({ tries }: History) =>
  tries.map((browser): Look => {
    if (browser === "works") return { isOpen: true, told: [] };
    const reason = typeof browser === "string" ? browser : MEANS[browser.error];
    return { isOpen: false, told: [reason] };
  });

// --- Driver -----------------------------------------------------------------

/** What the page says, in either language. */
const TEXTS: Record<Reason, RegExp> = {
  denied: /access denied|pääsy evätty/,
  none: /No camera was found|Kameraa ei löytynyt/,
  "not started": /could not start|ei käynnistynyt/,
  "no HTTPS": /requires a secure HTTPS|vaatii suojatun HTTPS/,
  "no support": /is not supported|ei ole tuettu/,
};
const WORDS = {
  en: { edit: "Edit Identity", open: "Open Camera" },
  fi: { edit: "Muokkaa profiilia", open: "Avaa kamera" },
};

function driver(
  { lng, where, tries }: History,
  observe: (c: string, v: unknown) => void,
) {
  return phone.withPhone([CODE], observe, async () => {
    const words = WORDS[lng];
    if (where === "lobby") {
      await phone.scan(CODE);
      await phone.load(`/${lng}/lobby`);
      await phone.press(words.edit);
    } else await phone.load(`/${lng}/identify?next=create`);
    const shutter = () => phone.shown('button[aria-label="Take Photo"]')[0];
    for (const browser of tries) {
      vi.stubGlobal("isSecureContext", browser !== "no HTTPS");
      let asks = 0;
      giveCamera(
        browser === "no support"
          ? null
          : () => {
              const at = asks++ ? "view" : "tap";
              return typeof browser === "object" && browser.at === at
                ? browser
                : "works";
            },
      );
      await phone.press(words.open);
      const texts = phone.texts();
      observe("try", {
        isOpen: shutter() !== undefined,
        told: (Object.keys(TEXTS) as Reason[]).filter((reason) =>
          texts.some((text) => TEXTS[reason].test(text)),
        ),
      });
      const close = shutter()?.nextElementSibling;
      if (close) await phone.tap(close);
    }
  });
}

// --- Law --------------------------------------------------------------------

oracleProperty<History, Look[]>({
  id: LAW,
  owns: ["app/hooks/useCamera.ts"],
  law: {
    statement:
      "For every camera failure, the player is told what went wrong: access was denied, there is no camera, or the camera couldn't start.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-28: for every camera failure, the player is told whether access was denied, there is no camera, or it couldn't start.",
    limits:
      "The browser's error decides the reason. A camera that stops once it is open is not judged.",
  },
  histories: {
    arbitrary,
    runs: 40,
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
  reached,
  driver,
  check: (_, trace, expected) => check(LAW, trace, "try", expected),
  calibrations: calibration(LAW, "NotFoundError at the tap", "try", {
    isOpen: false,
    told: ["denied"],
  }),
});
