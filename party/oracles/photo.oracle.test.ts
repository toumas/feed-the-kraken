/**
 * This oracle owns the profile photo that a player takes: the picture the
 * table gets shows what the camera saw, in the shape and size promised for it.
 *
 * ```ts
 * take(480, 640) // → the middle 480 × 480 of what the camera saw, not mirrored
 * take(480, 640) // → the same, when the camera squeezes a picture asked to be square
 * take(1080, 1920) // → 512 × 512 pixels
 * take(300, 400) // → 300 × 300 pixels
 * ```
 *
 * Why not ask the camera for a square? The standard lets a browser crop its
 * picture to the shape a page asks for, but some cameras squeeze it instead,
 * and the page cannot tell. A round face came out 1.36 times as wide as tall.
 *
 * For every photo a player takes, the saved picture shows what the camera saw:
 * the same proportions, not mirrored, cropped only to the centred square the
 * preview showed. It is at most 512 pixels a side, never enlarged, and small
 * enough for the server to take. Decision by Tuomas Ukkola (GitHub toumas),
 * 2026-12-29. The preview itself is a mirror, as on a phone's own camera.
 *
 * The model gets the size of the scene in front of the camera, and predicts
 * which part of it each edge of the picture shows. The driver takes photos in
 * the real lobby editor and saves them. Its camera gives the whole scene, but
 * a page that asks for a shape gets a square, cropped or squeezed. Its canvas
 * draws nothing: it works out which part of the scene lies at its edges, and
 * writes that into the picture. The check reads the picture that reached the
 * real server's table. Some players tap before the camera shows anything: no
 * photo is taken then, and the camera stays open.
 *
 * Limits: a camera that distorts a picture nobody asked it to shape is not
 * judged, as a page cannot tell. How the browser compresses is a stand-in, by
 * the largest pictures measured in Chromium. The preview's own looks are not
 * judged.
 */
import { oracleProperty } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { giveCamera } from "./camera";
import { calibration, check } from "./parts";
import * as phone from "./phone";

const CODE = "AAAAAA";

// --- Histories --------------------------------------------------------------

interface Shot {
  /** What the camera sees, in its own pixels. */
  width: number;
  height: number;
  /** What it does to a picture that a page wants in another shape. */
  shaping: "crops" | "squeezes";
  /** The player taps once before the camera shows anything. */
  isEarly: boolean;
}
type History = Shot[];
const pixels = fc.integer({ min: 100, max: 4000 });
const arbitrary: fc.Arbitrary<History> = fc.array(
  fc.record({
    width: pixels,
    height: pixels,
    shaping: fc.constantFrom("crops", "squeezes"),
    isEarly: fc.boolean(),
  }),
  { minLength: 1, maxLength: 3 },
) as fc.Arbitrary<History>;
const portrait: Shot = {
  width: 480,
  height: 640,
  shaping: "crops",
  isEarly: false,
};
const landscape: Shot = { ...portrait, width: 640, height: 480 };
const cases: Record<string, History> = {
  portrait: [portrait],
  landscape: [landscape],
  square: [{ ...portrait, height: 480 }],
  "a camera that squeezes": [{ ...portrait, shaping: "squeezes" }],
  "smaller than the limit": [{ ...portrait, width: 300, height: 400 }],
  "larger than the limit": [{ ...portrait, width: 1080, height: 1920 }],
  "tapped too early": [{ ...portrait, isEarly: true }],
  "turned between photos": [portrait, landscape],
};
function reached(shots: History) {
  const states = shots.flatMap(({ width, height, shaping, isEarly }) => [
    width < height ? "portrait" : width > height ? "landscape" : "square",
    Math.min(width, height) > 512
      ? "larger than the limit"
      : "smaller than the limit",
    ...(shaping === "squeezes" ? ["a camera that squeezes"] : []),
    ...(isEarly ? ["tapped too early"] : []),
  ]);
  if (states.includes("portrait") && states.includes("landscape"))
    states.push("turned between photos");
  return [...new Set(states)];
}

// --- Model ------------------------------------------------------------------

/** The part of the scene at the picture's own edges. A mirror swaps two. */
interface Part {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
const NO_PHOTO = "none, and the camera is open";

/** The largest square in the middle: what is left over is cut off evenly. */
const shows = (shots: History) =>
  shots.flatMap(({ width, height, isEarly }): (Part | string)[] => {
    const side = Math.min(width, height);
    const part = {
      left: (width - side) / 2,
      right: (width + side) / 2,
      top: (height - side) / 2,
      bottom: (height + side) / 2,
    };
    return isEarly ? [NO_PHOTO, part] : [part];
  });
const sizes = (shots: History) =>
  shots.map(({ width, height }) => {
    const side = Math.min(width, height, 512);
    return { width: side, height: side };
  });

// --- Driver -----------------------------------------------------------------

/** One axis of what is drawn: scene = at + per × the canvas's own pixel. */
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

/** The camera in front of the scene, and a canvas that knows where it is. */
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

  const drawn = new WeakMap<HTMLCanvasElement, { x: Axis; y: Axis }>();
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
      drawImage: (_: unknown, ...n: number[]) => {
        // As the standard has it: (to), (to, size), or (from, size, to, size).
        const whole = [0, 0, frame.width, frame.height];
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
        drawn.set(this, {
          x: axis(lies.x, [sx, sw, dx, dw], move.x, zoom.x),
          y: axis(lies.y, [sy, sh, dy, dh], move.y, zoom.y),
        });
      },
    } as unknown as null;
  });
  vi.spyOn(canvas, "toDataURL").mockImplementation(function (
    this: HTMLCanvasElement,
    type?: string,
    quality?: number,
  ) {
    const is = drawn.get(this);
    const end = ({ at, per }: Axis, length: number) => round(at + per * length);
    const picture = {
      width: this.width,
      height: this.height,
      part: is && {
        left: end(is.x, 0),
        right: end(is.x, this.width),
        top: end(is.y, 0),
        bottom: end(is.y, this.height),
      },
    };
    const length = this.width * this.height * perPixel(type, quality);
    return `data:image/jpeg,${JSON.stringify(picture)}`.padEnd(length);
  });
}

function driver(shots: History, observe: (c: string, v: unknown) => void) {
  return phone.withPhone([CODE], observe, async () => {
    await phone.scan(CODE);
    const shutter = () => phone.shown('button[aria-label="Take Photo"]')[0];
    for (const shot of shots) {
      let isReady = !shot.isEarly;
      giveScene(shot, () => isReady);
      await phone.press("Edit Identity");
      await phone.press("Open Camera");
      if (shot.isEarly) {
        await phone.tap(shutter());
        observe("shows", shutter() ? NO_PHOTO : "the camera is gone");
        isReady = true;
      }
      await phone.tap(shutter());
      await phone.press("Save Profile");
      const me = phone
        .at(CODE)
        .context.players.find(({ id }) => id === phone.ME);
      const [, picture = "null"] = me?.photoUrl?.split(/,(.*)/) ?? [];
      const { part, ...size } = JSON.parse(picture) ?? {};
      observe("shows", part ?? "no new photo");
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

oracleProperty<History, (Part | string)[]>({
  ...shared,
  owns: ["app/components/PhotoCamera.tsx"],
  id: "photo-shows",
  law: {
    statement:
      "For every photo a player takes, the saved picture shows what the camera saw: the same proportions, not mirrored, cropped only to the centred square the preview showed.",
    authority:
      "Decision by Tuomas Ukkola (GitHub toumas), 2026-12-29: for every photo a player takes, the saved picture shows what the camera saw: the same proportions, not mirrored, cropped only to the centred square the preview showed.",
    limits:
      "A camera that distorts a picture nobody asked it to shape is not judged. The preview's own looks are not judged.",
  },
  model: shows,
  check: (_, trace, expected) => check("photo-shows", trace, "shows", expected),
  // A mirrored picture.
  calibrations: calibration("photo-shows", "portrait", "shows", {
    left: 480,
    right: 0,
    top: 80,
    bottom: 560,
  }),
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
