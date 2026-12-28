import { vi } from "vitest";
import * as phone from "./phone";

// The camera of the phone in ./phone, which only one page part can use at a
// time, as on many phones. No oracle's model reads this file.

/** What the browser answers a page that asks for the camera. */
type Answer = () => "works" | { error: string };

/** The photo that a camera takes. */
export const PHOTO = "data:image/taken";

/** Gives the browser a camera, or none that a page can ask for. */
export function giveCamera(answer: Answer | null, photo = PHOTO) {
  let isBusy = false;
  const track = {
    stop() {
      isBusy = false;
    },
  };
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
    getAudioTracks: () => [],
    removeTrack() {},
  };
  const getUserMedia = async ({ video }: MediaStreamConstraints) => {
    if (!video) throw new TypeError("Neither audio nor video is requested");
    // The camera on the back is free, and shows nobody's face.
    if ((video as MediaTrackConstraints).facingMode !== "user")
      return { ...stream, getTracks: () => [], getVideoTracks: () => [] };
    const said = answer?.() ?? "works";
    if (said !== "works") throw new DOMException("", said.error);
    if (isBusy) throw new DOMException("In use", "NotReadableError");
    isBusy = true;
    return stream;
  };
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: answer ? { getUserMedia } : undefined,
  });
  // jsdom plays no video and draws nothing.
  vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(9);
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(9);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    translate() {},
    scale() {},
    drawImage() {},
  } as unknown as null);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(photo);
}

/** Takes a photo in the profile editor, or just opens the camera. */
export async function openCamera(takes: boolean) {
  await phone.press("Open Camera");
  const [shutter] = phone.shown('button[aria-label="Take Photo"]');
  if (takes) await phone.tap(shutter);
}
