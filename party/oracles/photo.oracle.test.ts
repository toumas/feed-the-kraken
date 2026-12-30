/**
 * This oracle owns the profile photo that a player takes: the picture the
 * table gets shows what the camera saw, in the shape and size promised for it,
 * under the hat that the player tried on.
 *
 * ```ts
 * take(480, 640) // → the middle 480 × 480 of what the camera saw, not mirrored
 * take(480, 640) // → the same, when the camera squeezes a picture asked to be square
 * take(1080, 1920) // → 512 × 512 pixels
 * tap("Captain's hat"); take(480, 640) // → the same picture, with that hat over it
 * tap("Captain's hat"); tap("No hat"); take(480, 640) // → no hat
 * ```
 *
 * Why not ask the camera for a square? The standard lets a browser crop its
 * picture to the shape a page asks for, but some cameras squeeze it instead,
 * and the page cannot tell. A round face came out 1.36 times as wide as tall.
 *
 * For every photo a player takes, the saved picture shows what the camera saw,
 * under the hat the player picked, if any: the same proportions, not mirrored,
 * cropped only to the centred square the preview showed. For every hat a
 * player picks, the preview shows that hat and no other, and the saved photo
 * shows it in the same place on the head; with no hat picked, neither shows
 * one. Decisions by Tuomas Ukkola (GitHub toumas), 2026-12-30. The picture is
 * at most 512 pixels a side, never enlarged, and small enough for the server
 * to take, by the same, 2026-12-29. The preview is a mirror, hat and all.
 *
 * A hat is a drawing as large as the whole square, so it is in its place when
 * it fills the photo as it fills the preview. The model gets the scene in
 * front of the camera and the hats picked, and predicts what lies at the
 * photo's edges. The driver picks hats and takes photos in the real lobby
 * editor, in both languages, and saves them. Its camera gives the whole scene,
 * but a page that asks for a shape gets a square, cropped or squeezed. Its
 * canvas draws nothing: it works out what lies at its edges, layer by layer,
 * and writes that into the picture that reaches the real server's table. A
 * hat's drawing may come late, or never. Whoever taps before the camera or the
 * hat shows gets no photo, and the camera stays open. A hat that never comes
 * is off again.
 *
 * Limits: a camera that distorts a picture nobody asked it to shape is not
 * judged, as a page cannot tell. How the browser compresses is a stand-in, by
 * the largest pictures measured in Chromium. How the page lays the hat over
 * the preview takes a browser: e2e/hats.spec.ts. A hat does not follow the
 * face.
 */
import { existsSync } from "node:fs";
import { oracleProperty } from "@tanstack/oracles";
import { fireEvent } from "@testing-library/react";
import * as fc from "fast-check";
import { vi } from "vitest";
import { giveCamera } from "./camera";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const CODE = "AAAAAA";

// --- Histories --------------------------------------------------------------

type Hat = "none" | "captain" | "sailor" | "bandana" | "cult" | "kraken";
interface Pick {
  hat: Hat;
  /** When the drawing of the hat arrives. Without a hat, there is none. */
  comes: "at once" | "late" | "never";
}
interface Shot {
  /** What the camera sees, in its own pixels. */
  width: number;
  height: number;
  /** What it does to a picture that a page wants in another shape. */
  shaping: "crops" | "squeezes";
  /** The player taps once before the camera shows anything. */
  isEarly: boolean;
  /** The hats tried on, one after the other. A late one makes them wait. */
  picks: Pick[];
}
interface History {
  lng: "en" | "fi";
  shots: Shot[];
}
const HATS = ["captain", "sailor", "bandana", "cult", "kraken"] as const;
const pixels = fc.integer({ min: 100, max: 4000 });
const arbitrary: fc.Arbitrary<History> = fc.record({
  lng: fc.constantFrom("en", "fi"),
  shots: fc.array(
    fc.record({
      width: pixels,
      height: pixels,
      shaping: fc.constantFrom("crops", "squeezes"),
      isEarly: fc.boolean(),
      picks: fc.array(
        fc.oneof(
          {
            weight: 1,
            arbitrary: fc.record({
              hat: fc.constant("none"),
              comes: fc.constant("at once"),
            }),
          },
          {
            weight: 4,
            arbitrary: fc.record({
              hat: fc.constantFrom(...HATS),
              comes: fc.constantFrom("at once", "late", "never"),
            }),
          },
        ),
        { maxLength: 6 },
      ),
    }),
    { minLength: 1, maxLength: 3 },
  ),
}) as fc.Arbitrary<History>;
const portrait: Shot = {
  width: 480,
  height: 640,
  shaping: "crops",
  isEarly: false,
  picks: [],
};
const landscape: Shot = { ...portrait, width: 640, height: 480 };
const now = (hat: Hat): Pick => ({ hat, comes: "at once" });
const late = (hat: Hat): Pick => ({ hat, comes: "late" });
const never = (hat: Hat): Pick => ({ hat, comes: "never" });
const one = (...shots: Shot[]): History => ({ lng: "en", shots });
const trying = (...picks: Pick[]) => one({ ...portrait, picks });
const cases: Record<string, History> = {
  portrait: one(portrait),
  landscape: one(landscape),
  square: one({ ...portrait, height: 480 }),
  "a camera that squeezes": one({ ...portrait, shaping: "squeezes" }),
  "smaller than the limit": one({ ...portrait, width: 300, height: 400 }),
  "larger than the limit": one({ ...portrait, width: 1080, height: 1920 }),
  "tapped too early": one({ ...portrait, isEarly: true }),
  "turned between photos": one(portrait, landscape),
  "a hat on": trying(now("captain")),
  "every hat, in Finnish": { ...trying(...HATS.map(now)), lng: "fi" },
  "taken off": trying(now("cult"), now("none")),
  "a late hat": trying(late("sailor")),
  "another hat, late": trying(now("bandana"), late("kraken")),
  "a hat that never comes": trying(never("captain")),
};
function reached({ lng, shots }: History) {
  const states = shots.flatMap(({ width, height, shaping, isEarly, picks }) => {
    const last = picks.at(-1);
    const before = picks.at(-2);
    const isHat = (pick?: Pick) => pick !== undefined && pick.hat !== "none";
    return [
      width < height ? "portrait" : width > height ? "landscape" : "square",
      Math.min(width, height) > 512
        ? "larger than the limit"
        : "smaller than the limit",
      ...(shaping === "squeezes" ? ["a camera that squeezes"] : []),
      ...(isEarly ? ["tapped too early"] : []),
      ...(isHat(last) && last?.comes === "at once" ? ["a hat on"] : []),
      ...(lng === "fi" &&
      HATS.every((hat) => picks.some((pick) => pick.hat === hat))
        ? ["every hat, in Finnish"]
        : []),
      ...(last?.hat === "none" && isHat(before) ? ["taken off"] : []),
      ...(wear(picks).at(-1)?.isShown === false ? ["a late hat"] : []),
      ...(last?.comes === "late" &&
      before?.comes === "at once" &&
      isHat(before) &&
      before.hat !== last.hat
        ? ["another hat, late"]
        : []),
      ...(picks.some(({ comes }) => comes === "never")
        ? ["a hat that never comes"]
        : []),
    ];
  });
  if (states.includes("portrait") && states.includes("landscape"))
    states.push("turned between photos");
  return [...new Set(states)];
}

// --- Model ------------------------------------------------------------------

/** What lies at the picture's own edges. A mirror swaps left and right. */
interface Part {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
/** The part of the scene that a photo shows, and the hats over it. */
type Shown = (Part & { under: string[] }) | string;
const NO_PHOTO = "none, and the camera is open";

/** What the player has on after each pick, and whether its drawing is there. */
function wear(picks: Pick[]) {
  let on: { hat: Hat; isShown: boolean } = { hat: "none", isShown: true };
  return picks.map(({ hat, comes }) => {
    // A hat that is on already has come.
    if (hat !== on.hat || !on.isShown)
      on =
        comes === "never"
          ? { hat: "none", isShown: true }
          : { hat, isShown: comes === "at once" };
    return on;
  });
}
const hats = (hat: Hat) => (hat === "none" ? [] : [hat]);

/** The largest square in the middle: what is left over is cut off evenly. */
const shows = ({ shots }: History) =>
  shots.flatMap(({ width, height, isEarly, picks }): Shown[] => {
    const side = Math.min(width, height);
    const on = wear(picks).at(-1);
    const photo = {
      left: (width - side) / 2,
      right: (width + side) / 2,
      top: (height - side) / 2,
      bottom: (height + side) / 2,
      under: hats(on?.hat ?? "none"),
    };
    return isEarly || on?.isShown === false ? [NO_PHOTO, photo] : [photo];
  });
const sizes = ({ shots }: History) =>
  shots.map(({ width, height }) => {
    const side = Math.min(width, height, 512);
    return { width: side, height: side };
  });

/** What the page says of the hats, and what it shows. */
type Look =
  /** Each hat on offer, by its name in the player's language. */
  | { offered: Record<string, string[]> }
  | { picked: string[]; named: string[]; preview: string[] }
  /** The hats in the photo, and the part of each at the photo's edges. */
  | { photo: ({ hat: string } & Part)[] };
const NAMES: Record<History["lng"], Record<Hat, string>> = {
  en: {
    none: "No hat",
    captain: "Captain's hat",
    sailor: "Sailor's cap",
    bandana: "Bandana",
    cult: "Cult hood",
    kraken: "Kraken",
  },
  fi: {
    none: "Ei hattua",
    captain: "Kapteenin hattu",
    sailor: "Merimieslakki",
    bandana: "Huivi",
    cult: "Kultin huppu",
    kraken: "Kraken",
  },
};
const looks = ({ lng, shots }: History) =>
  shots.flatMap(({ picks }): Look[] => {
    const look = ({ hat, isShown }: { hat: Hat; isShown: boolean }) => ({
      picked: [hat],
      named: [NAMES[lng][hat]],
      preview: isShown ? hats(hat) : [],
    });
    const none = { hat: "none" as const, isShown: true };
    const worn = [none, ...wear(picks)];
    const { hat } = worn.at(-1) ?? none;
    const all = ["none", ...HATS] as const;
    return [
      {
        offered: Object.fromEntries(all.map((h) => [NAMES[lng][h], hats(h)])),
      },
      ...worn.map(look),
      // By the photo, everything has come.
      look({ hat, isShown: true }),
      {
        photo: hats(hat).map((h) => ({
          ...{ hat: h, left: 0, right: 1, top: 0, bottom: 1 },
        })),
      },
    ];
  });

// --- Driver -----------------------------------------------------------------

/** One axis of what is drawn: its own place = at + per × the canvas's pixel. */
interface Axis {
  at: number;
  per: number;
}
const round = (n: number) => Math.round(n * 1000) / 1000;

/** The most characters a pixel takes, by quality: noise, in Chromium. */
const perPixel = (type?: string, quality = 0.92) =>
  type !== "image/jpeg"
    ? 4
    : quality > 0.8
      ? 1.18
      : quality > 0.7
        ? 0.86
        : 0.71;

/** The hat that an image is of, if next/image takes it and the file exists. */
const hatIn = (img: HTMLImageElement) => {
  const missing = ["alt", "width", "height"].filter(
    (a) => !img.hasAttribute(a),
  );
  if (missing.length) return `an image without ${missing}`;
  const src = img.getAttribute("src") ?? "";
  const [, hat] = /^\/hats\/(\w+)\.svg$/.exec(src) ?? [];
  return hat && existsSync(`public${src}`) ? hat : src;
};
/** Drawings are 512 pixels wide. */
const DRAWN = 512;

/**
 * The camera in front of the scene, the drawings that have come, and a canvas
 * that knows what lies where.
 */
function giveScene({ width, height, shaping }: Shot, isReady: () => boolean) {
  giveCamera(() => "works");
  let frame = { width, height };
  // The camera on the back sees nobody.
  let isFront = false;
  // Where the frame lies in the scene, and how much of it a pixel shows.
  let lies = { x: { at: 0, per: 1 }, y: { at: 0, per: 1 } };
  const { getUserMedia } = navigator.mediaDevices;
  navigator.mediaDevices.getUserMedia = async (asked) => {
    const {
      aspectRatio,
      width: w,
      height: h,
      facingMode,
    } = asked?.video as MediaTrackConstraints;
    isFront = facingMode === "user";
    const side = Math.min(width, height);
    const isShaped = [aspectRatio, w, h].some((x) => x !== undefined);
    const along = (length: number): Axis =>
      !isShaped
        ? { at: 0, per: 1 }
        : shaping === "crops"
          ? { at: (length - side) / 2, per: 1 }
          : { at: 0, per: length / side };
    frame = isShaped ? { width: side, height: side } : { width, height };
    lies = { x: along(width), y: along(height) };
    return getUserMedia(asked);
  };
  const video = HTMLVideoElement.prototype;
  for (const [name, of] of [
    ["videoWidth", "width"],
    ["videoHeight", "height"],
  ] as const)
    vi.spyOn(video, name, "get").mockImplementation(() =>
      isReady() && isFront ? frame[of] : 0,
    );
  // The page shows the camera in a small square.
  vi.spyOn(video, "clientWidth", "get").mockReturnValue(236);
  // An image keeps what it shows until the next one has come.
  const come = new WeakMap<HTMLImageElement, string>();
  const image = HTMLImageElement.prototype;
  vi.spyOn(image, "naturalWidth", "get").mockImplementation(function (
    this: HTMLImageElement,
  ) {
    return come.has(this) ? DRAWN : 0;
  });
  vi.spyOn(image, "complete", "get").mockImplementation(function (
    this: HTMLImageElement,
  ) {
    return come.has(this);
  });

  interface Layer {
    what: string;
    x: Axis;
    y: Axis;
  }
  const drawn = new WeakMap<HTMLCanvasElement, Layer[]>();
  const canvas = HTMLCanvasElement.prototype;
  vi.spyOn(canvas, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    let move = { x: 0, y: 0 };
    let zoom = { x: 1, y: 1 };
    return {
      translate(x: number, y: number) {
        move = { x: move.x + zoom.x * x, y: move.y + zoom.y * y };
      },
      scale(x: number, y: number) {
        zoom = { x: zoom.x * x, y: zoom.y * y };
      },
      drawImage: (
        from: HTMLVideoElement | HTMLImageElement,
        ...n: number[]
      ) => {
        const isHat = from instanceof HTMLImageElement;
        const what = isHat ? come.get(from) : "scene";
        // As the standard has it, what has not come is not drawn.
        if (what === undefined) return;
        const share = { at: 0, per: 1 / DRAWN };
        const lie = isHat ? { x: share, y: share } : lies;
        // As the standard has it: (to), (to, size), or (from, size, to, size).
        const whole = isHat
          ? [0, 0, DRAWN, DRAWN]
          : [0, 0, frame.width, frame.height];
        const [sx, sy, sw, sh] = n.length === 8 ? n : whole;
        const [dx, dy, dw = sw, dh = sh] = n.length === 8 ? n.slice(4) : n;
        const axis = (
          lie: Axis,
          [from, size, to, length]: number[],
          moved: number,
          zoomed: number,
        ): Axis => {
          const per = size / length / zoomed;
          const at = from - (moved / zoomed + to) * (size / length);
          return { at: lie.at + lie.per * at, per: lie.per * per };
        };
        const layer = {
          what,
          x: axis(lie.x, [sx, sw, dx, dw], move.x, zoom.x),
          y: axis(lie.y, [sy, sh, dy, dh], move.y, zoom.y),
        };
        drawn.set(this, [...(drawn.get(this) ?? []), layer]);
      },
    } as unknown as null;
  });
  vi.spyOn(canvas, "toDataURL").mockImplementation(function (
    this: HTMLCanvasElement,
    type?: string,
    quality?: number,
  ) {
    const end = ({ at, per }: Axis, length: number) => round(at + per * length);
    const picture = {
      width: this.width,
      height: this.height,
      layers: (drawn.get(this) ?? []).map(({ what, x, y }) => ({
        what,
        left: end(x, 0),
        right: end(x, this.width),
        top: end(y, 0),
        bottom: end(y, this.height),
      })),
    };
    const length = this.width * this.height * perPixel(type, quality);
    return `data:image/jpeg,${JSON.stringify(picture)}`.padEnd(length);
  });
  return come;
}

const WORDS = {
  en: { edit: "Edit Identity", open: "Open Camera", save: "Save Profile" },
  fi: {
    edit: "Muokkaa profiilia",
    open: "Avaa kamera",
    save: "Tallenna profiili",
  },
};

function driver(
  { lng, shots }: History,
  observe: (c: string, v: unknown) => void,
) {
  return phone.withPhone([CODE], observe, async () => {
    const words = WORDS[lng];
    const names = Object.entries(NAMES[lng]);
    await phone.scan(CODE);
    if (lng !== "en") await phone.load(`/${lng}/lobby`);
    const shutter = () => phone.shown('button[aria-label="Take Photo"]')[0];
    const button = (name: string) => phone.shown(`button[title="${name}"]`)[0];
    const srcs = (within?: Element | null) =>
      [...(within?.querySelectorAll("img") ?? [])].map((img) => ({
        img,
        src: hatIn(img),
      }));
    for (const shot of shots) {
      let isReady = !shot.isEarly;
      const come = giveScene(shot, () => isReady);
      await phone.press(words.edit);
      await phone.press(words.open);
      observe("hat", {
        offered: Object.fromEntries(
          names.map(([, name]) => [
            name,
            srcs(button(name)).map(({ src }) => src),
          ]),
        ),
      });
      const preview = () => srcs(shutter()?.parentElement);
      const look = () =>
        observe("hat", {
          picked: names
            .filter(
              ([, n]) => button(n)?.getAttribute("aria-pressed") === "true",
            )
            .map(([hat]) => hat),
          named: names
            .map(([, n]) => n)
            .filter((n) => phone.texts().includes(n)),
          preview: preview().flatMap(({ img }) => come.get(img) ?? []),
        });
      /** The drawings that the preview waits for arrive, or fail to. */
      const arrive = async (event: "load" | "error") => {
        for (const { img, src } of preview()) {
          if (come.get(img) === src) continue;
          if (event === "load") come.set(img, src);
          fireEvent[event](img);
        }
        await phone.pass(50);
      };
      look();
      for (const { hat, comes } of shot.picks) {
        await phone.press(NAMES[lng][hat]);
        if (comes !== "late")
          await arrive(comes === "never" ? "error" : "load");
        look();
      }
      if (
        shot.isEarly ||
        preview().some(({ img, src }) => come.get(img) !== src)
      ) {
        await phone.tap(shutter());
        observe("shows", shutter() ? NO_PHOTO : "the camera is gone");
        isReady = true;
        await arrive("load");
      }
      look();
      await phone.tap(shutter());
      await phone.press(words.save);
      const me = phone
        .at(CODE)
        .context.players.find(({ id }) => id === phone.ME);
      const [, picture = "null"] = me?.photoUrl?.split(/,(.*)/) ?? [];
      const { layers = [], ...size } = JSON.parse(picture) ?? {};
      const [scene, ...above] = layers as ({ what: string } & Part)[];
      const { what, ...part } = scene ?? { what: "no new photo" };
      observe(
        "shows",
        what === "scene" ? { ...part, under: above.map((l) => l.what) } : what,
      );
      observe("hat", {
        photo: above.map(({ what: hat, ...edges }) => ({ hat, ...edges })),
      });
      observe("size", size);
    }
  });
}

// --- Laws -------------------------------------------------------------------

const shared = {
  histories: {
    arbitrary,
    runs: 25,
    fixedSeeds: [1212],
    bases: 1,
    states: Object.keys(cases),
    constructed: Object.entries(cases).map(([name, value]) => ({
      name,
      enters: [name],
      build: () => value,
    })),
  },
  reached,
  driver,
};

oracleProperty<History, Shown[]>({
  ...shared,
  owns: ["app/components/PhotoCamera.tsx"],
  id: "photo-shows",
  law: {
    statement:
      "For every photo a player takes, the saved picture shows what the camera saw, under the hat the player picked, if any: the same proportions, not mirrored, cropped only to the centred square the preview showed.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-30: for every photo a player takes, the saved picture shows what the camera saw, under the hat the player picked, if any: the same proportions, not mirrored, cropped only to the centred square the preview showed.",
    limits:
      "A camera that distorts a picture nobody asked it to shape is not judged.",
  },
  model: shows,
  check: (_, trace, expected) => check("photo-shows", trace, "shows", expected),
  // A mirrored picture.
  calibrations: calibration("photo-shows", "portrait", "shows", {
    left: 480,
    right: 0,
    top: 80,
    bottom: 560,
    under: [],
  }),
});

oracleProperty<History, Look[]>({
  ...shared,
  owns: ["app/components/PhotoCamera.tsx"],
  id: "photo-hat",
  law: {
    statement:
      "For every hat a player picks, the preview shows that hat and no other, and the saved photo shows it in the same place on the head. With no hat picked, neither shows one.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-30: for every hat a player picks, the preview shows that hat and no other, and the saved photo shows it in the same place on the head. With no hat picked, neither shows one.",
    limits:
      "How the page lays the hat over the preview takes a browser: e2e/hats.spec.ts. A hat whose drawing never comes is off again. A hat does not follow the face.",
  },
  model: looks,
  check: (_, trace, expected) => check("photo-hat", trace, "hat", expected),
  // The hat stays behind in the preview.
  calibrations: calibration("photo-hat", "a hat on", "hat", { photo: [] }),
});

oracleProperty<History, { width: number; height: number }[]>({
  ...shared,
  owns: ["app/components/PhotoCamera.tsx"],
  id: "photo-size",
  law: {
    statement:
      "For every photo a player takes, the saved picture is as large as the square the camera saw, up to 512 pixels a side, and the server takes it.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-29: photos are saved at up to 512 × 512, never enlarged, and within the server's photo limit.",
    limits:
      "How the browser compresses is a stand-in, by the largest pictures measured in Chromium.",
  },
  model: sizes,
  check: (_, trace, expected) => check("photo-size", trace, "size", expected),
  // The size of the preview on the page.
  calibrations: calibration("photo-size", "portrait", "size", {
    width: 236,
    height: 236,
  }),
});
