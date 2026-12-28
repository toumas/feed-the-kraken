/**
 * This oracle owns which language the app opens in: the one the player last
 * picked. It is checked on the address where the browser ends up, and owns
 * middleware.ts and app/components/LanguageSelector.tsx.
 *
 * ```ts
 * pick("fi"); scanCode() // → /fi/identify?next=join&code=…
 * pick("fi"); closeBrowser(); open("/") // → /fi
 * pick("fi"); open("/en/join"); open("/") // → /en/join, then /fi
 * open("/") // → /fi, when nothing is picked and the browser prefers Finnish
 * ```
 *
 * Whose language is it after a tap on Suomi? The page the tap was made on is
 * English, and the browser names that page when it asks for the next one. An
 * app that learns the language from there remembers the one the player has
 * just turned down.
 *
 * For every language a player picks, the app opens in it until they pick
 * another, also from a QR code or after the browser has been closed. Decision
 * by Tuomas Ukkola (GitHub toumas), 2026-12-28. A link that names a language
 * opens in that one and picks nothing; a file has no language. Until a player picks, the browser's own
 * preference decides, and English if the app speaks none of its languages.
 *
 * The model remembers the last pick. The driver is a browser around the app's
 * own language buttons and middleware: it follows redirects, says which page
 * it comes from, and keeps cookies by the rules of the strictest browser,
 * Safari: one without an age goes when the browser is closed, and one that a
 * page's script set goes after seven days.
 *
 * Limits: a year without opening the app in the picked language forgets it, as
 * does a browser that is told to clear its cookies. Next.js routes and draws the pages, and is not
 * run.
 */
import { oracleProperty } from "@tanstack/oracles";
import { cleanup, fireEvent, render } from "@testing-library/react";
import * as fc from "fast-check";
import { unstable_doesMiddlewareMatch as isPage } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { vi } from "vitest";
import { LanguageSelector } from "../../app/components/LanguageSelector";
import { config, middleware } from "../../middleware";
import { calibration, check } from "./parts";

const LAW = "language";
const SITE = "http://localhost:3000";
const DAY = 24 * 60 * 60 * 1000;

// Next.js looks for this global when it loads.
await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  Object.assign(globalThis, { AsyncLocalStorage });
});
/** The page on the screen, and what the app does to go to another. */
const page = vi.hoisted(() => ({ path: "/en", go: (_: string) => {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (path: string) => page.go(path) }),
  usePathname: () => page.path,
  useParams: () => ({ lng: page.path.split("/")[1] }),
}));

// --- Histories --------------------------------------------------------------

const PREFERS = {
  "fi-FI,fi;q=0.9,en;q=0.8": "fi",
  "en-GB,en;q=0.9": "en",
  "sv-SE,sv;q=0.9,fi;q=0.8": "fi",
  "sv-SE": "en",
  "": "en",
} as const;
const PLACES = [
  "/",
  "/join",
  "/identify?next=join&code=ABC123",
  "/lobby",
  // They only begin as a language does.
  "/find",
  "/english",
] as const;
const step = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({ pick: fc.constantFrom("en" as const, "fi") }),
  },
  { weight: 3, arbitrary: fc.record({ open: fc.constantFrom(...PLACES) }) },
  fc.record({
    link: fc.constantFrom("en" as const, "fi"),
    to: fc.constantFrom("", "/join", "/lobby"),
  }),
  // Not a page, so in no language.
  fc.record({
    fetch: fc.constantFrom("/api/feedback", "/_next/image", "/sw.js"),
  }),
  fc.constant("close" as const),
  fc.record({ days: fc.integer({ min: 1, max: 364 }) }),
);
const arbitrary = fc.record({
  prefers: fc.constantFrom(
    ...(Object.keys(PREFERS) as (keyof typeof PREFERS)[]),
  ),
  /** What some other site at this address has left in the cookie. */
  junk: fc.option(fc.constantFrom("sv", "english")),
  steps: fc.array(step, { maxLength: 8, size: "max" }),
});
type History = typeof arbitrary extends fc.Arbitrary<infer T> ? T : never;

const english = "en-GB,en;q=0.9";
const finnish = "fi-FI,fi;q=0.9,en;q=0.8";
const code = { open: "/identify?next=join&code=ABC123" } as const;
const cases: Record<string, History> = {
  "nothing picked": {
    prefers: finnish,
    junk: null,
    steps: [{ open: "/join" }],
  },
  "no language known": { prefers: "sv-SE", junk: null, steps: [{ open: "/" }] },
  "picked, then a code": {
    prefers: english,
    junk: null,
    steps: [{ pick: "fi" }, code],
  },
  "picked, then closed": {
    prefers: finnish,
    junk: null,
    steps: [{ pick: "en" }, "close", { open: "/" }],
  },
  "back after months": {
    prefers: english,
    junk: null,
    steps: [{ pick: "fi" }, { days: 200 }, code],
  },
  "back again and again": {
    prefers: english,
    junk: null,
    steps: [{ pick: "fi" }, { days: 300 }, code, { days: 300 }, code],
  },
  "a link in the other language": {
    prefers: english,
    junk: null,
    steps: [{ pick: "fi" }, { link: "en", to: "/join" }, { open: "/" }],
  },
  "a link picks nothing": {
    prefers: english,
    junk: null,
    steps: [{ link: "fi", to: "" }, { open: "/" }],
  },
  "keeps the link's language": {
    prefers: english,
    junk: null,
    steps: [{ link: "fi", to: "" }, { pick: "fi" }, { open: "/" }],
  },
  "changed their mind": {
    prefers: english,
    junk: null,
    steps: [{ pick: "fi" }, { pick: "en" }, code],
  },
  "junk in the cookie": {
    prefers: finnish,
    junk: "sv",
    steps: [{ open: "/" }],
  },
  "not a page": {
    prefers: finnish,
    junk: null,
    steps: [{ fetch: "/api/feedback" }],
  },
  "only begins like one": {
    prefers: finnish,
    junk: null,
    steps: [{ open: "/english" }],
  },
};

// --- Model ------------------------------------------------------------------

type Step = History["steps"][number];
function walk({ prefers, junk, steps }: History) {
  let picked: "en" | "fi" | null = null;
  /** The days since the app was last open in the picked language. */
  let away = 0;
  let returns = 0;
  /** The page on the screen, without its language. */
  let place: string | null = null;
  let isClosed = false;
  let last: Step | null = null;
  let link: string | null = null;
  let hasChanged = false;
  const legal: Step[] = [];
  const seen: string[] = [];
  const reached = new Set<string>();
  const see = (language: string, to: string) => {
    if (language === picked) {
      returns = away > 7 ? returns + 1 : 0;
      away = 0;
    }
    seen.push(`/${language}${to === "/" ? "" : to}`);
    place = to.split("?")[0];
  };
  for (const s of steps) {
    if (s === "close") {
      isClosed = true;
      place = null;
    } else if ("days" in s) {
      if (away + s.days >= 365) continue;
      away += s.days;
      place = null;
    } else if ("fetch" in s) {
      reached.add("not a page");
      seen.push(s.fetch);
    } else if ("link" in s) {
      see(s.link, s.to);
      link = s.link;
    } else if ("pick" in s) {
      if (!picked && place !== null && link === s.pick)
        reached.add("keeps the link's language");
      if (picked && picked !== s.pick) hasChanged = true;
      picked = s.pick;
      isClosed = false;
      away = returns = 0;
      see(picked, place ?? "/");
      seen.push(`${picked === "fi" ? "Suomi" : "English"} is marked`);
      link = null;
    } else {
      const language = picked ?? PREFERS[prefers];
      if (/^\/(find|english)/.test(s.open)) reached.add("only begins like one");
      if (!picked) {
        reached.add("nothing picked");
        if (junk) reached.add("junk in the cookie");
        if (prefers === "sv-SE") reached.add("no language known");
        if (link && link !== language) reached.add("a link picks nothing");
      } else {
        if (last && typeof last === "object" && "pick" in last)
          reached.add("picked, then a code");
        if (isClosed) reached.add("picked, then closed");
        if (away > 7) reached.add("back after months");
        if (away > 7 && returns > 0) reached.add("back again and again");
        if (link && link !== picked)
          reached.add("a link in the other language");
        if (hasChanged) reached.add("changed their mind");
      }
      see(language, s.open);
      link = null;
    }
    legal.push(s);
    if (s === "close" || !("fetch" in s)) last = s;
  }
  return { legal, seen, reached: [...reached] };
}

// --- Driver -----------------------------------------------------------------

type Cookie = { value: string; path: string; ends: number | null };
function driver(h: History, observe: (c: string, v: unknown) => void) {
  let now = 0;
  const jar = new Map<string, Cookie>();
  if (h.junk) jar.set("i18next", { value: h.junk, path: "/", ends: null });
  const keep = (line: string, byScript: boolean) => {
    const [pair, ...rest] = line.split(";").map((x) => x.trim());
    const said = new Map(
      rest.map((x) => {
        const [k, v = ""] = x.split("=");
        return [k.toLowerCase(), v];
      }),
    );
    const [name, value] = pair.split("=");
    const age = said.has("max-age") ? Number(said.get("max-age")) * 1000 : null;
    const most = byScript ? 7 * DAY : Number.POSITIVE_INFINITY;
    jar.set(name, {
      value,
      path: said.get("path") ?? (page.path.replace(/\/[^/]*$/, "") || "/"),
      ends: age === null ? null : now + Math.min(age, most),
    });
  };
  const sent = (path: string) =>
    [...jar]
      .filter(([, c]) => (c.ends ?? now) >= now && path.startsWith(c.path))
      .map(([name, c]) => `${name}=${c.value}`)
      .join("; ");
  /** Goes to an address, from a page or from nowhere. */
  const visit = (to: string, from: string | null) => {
    let address = to;
    for (let hops = 0; hops < 5; hops++) {
      const headers = new Headers();
      if (h.prefers) headers.set("accept-language", h.prefers);
      if (from) headers.set("referer", from);
      const cookie = sent(address);
      if (cookie) headers.set("cookie", cookie);
      if (!isPage({ config, url: SITE + address })) break;
      // Next.js writes the query anew before the middleware sees it: "?a"
      // becomes "?a=".
      const asked = new URL(SITE + address);
      asked.search = new URLSearchParams(asked.search).toString();
      const answer = middleware(new NextRequest(asked, { headers }));
      for (const line of answer.headers.getSetCookie()) keep(line, false);
      const next = answer.headers.get("location");
      if (!next) break;
      const url = new URL(next);
      address = url.pathname + url.search;
    }
    // Next.js leaves out the last slash of a path.
    address = address.replace(/(?<=.)\/(?=\?|$)/, "");
    page.path = address.split("?")[0];
    return address;
  };

  Object.defineProperty(document, "cookie", {
    configurable: true,
    get: () => sent(page.path),
    set: (line: string) => keep(line, true),
  });
  page.go = (path) => void visit(path, SITE + page.path);
  let isOpen = false;
  try {
    for (const s of walk(h).legal) {
      if (s === "close") {
        for (const [name, { ends }] of jar) if (!ends) jar.delete(name);
        isOpen = false;
      } else if ("days" in s) {
        now += s.days * DAY;
        isOpen = false;
      } else if ("pick" in s) {
        if (!isOpen) visit("/", null);
        isOpen = true;
        const { getByText } = render(createElement(LanguageSelector));
        const choice = getByText(s.pick === "fi" ? "Suomi" : "English");
        const link = choice.getAttribute("href");
        if (link) page.go(link);
        else fireEvent.click(choice);
        cleanup();
        observe("address", page.path);
        const { container } = render(createElement(LanguageSelector));
        const marked = container.querySelectorAll('[class*="bg-cyan"]');
        observe(
          "address",
          `${[...marked].map((e) => e.textContent)} is marked`,
        );
        cleanup();
      } else if ("fetch" in s) {
        const was = page.path;
        observe("address", visit(s.fetch, isOpen ? SITE + was : null));
        page.path = was;
      } else {
        isOpen = true;
        observe(
          "address",
          "open" in s
            ? visit(s.open, null)
            : visit(`/${s.link}${s.to}`, "https://example.com/en/chat"),
        );
      }
    }
  } catch (error) {
    observe("error", String(error));
  } finally {
    cleanup();
    Reflect.deleteProperty(document, "cookie");
  }
}

// --- Law --------------------------------------------------------------------

const statement =
  "For every language a player picks, the app opens in it until they pick another, also from a QR code or after the browser has been closed.";
oracleProperty<History, string[]>({
  id: LAW,
  owns: ["middleware.ts", "app/components/LanguageSelector.tsx"],
  law: {
    statement,
    authority: `Decision by Tuomas Ukkola (GitHub toumas), 2026-12-28: ${statement} A link that names a language opens in that one.`,
    limits:
      "A year without opening the app in the picked language forgets it, as does clearing the browser's cookies. Next.js routes and draws the pages, and is not run.",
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
  model: (h) => walk(h).seen,
  reached: (h) => walk(h).reached,
  driver,
  check: (_, trace, seen) => check(LAW, trace, "address", seen),
  calibrations: calibration(LAW, "picked, then a code", "address", "/en"),
});
