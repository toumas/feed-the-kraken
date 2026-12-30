import { Ban, X } from "lucide-react";
import Image from "next/image";
import { useRef, useState } from "react";
import Webcam from "react-webcam";
import { useT } from "../i18n/client";

/** Sharp at the largest size that a page shows a photo in. */
const MAX_SIDE = 512;
/** At this size, keeps even the busiest picture within the server's limit. */
const QUALITY = 0.7;

const HATS = [
  "none",
  "captain",
  "sailor",
  "bandana",
  "cult",
  "kraken",
] as const;
/** The hat where a head goes in a photo: as large as the whole square. */
const drawingOf = (hat: string) => ({
  src: `/hats/${hat}.svg`,
  alt: "",
  width: MAX_SIDE,
  height: MAX_SIDE,
});

/**
 * The middle square of what the camera sees with the hat over it, once the
 * preview shows both.
 */
function takePhoto(video: HTMLVideoElement, hat: HTMLImageElement | null) {
  const { videoWidth, videoHeight } = video;
  const seen = Math.min(videoWidth, videoHeight);
  if (!seen || hat?.naturalWidth === 0) return;
  const canvas = document.createElement("canvas");
  const side = Math.min(seen, MAX_SIDE);
  canvas.width = side;
  canvas.height = side;
  const left = (videoWidth - seen) / 2;
  const top = (videoHeight - seen) / 2;
  const context = canvas.getContext("2d") as CanvasRenderingContext2D;
  context.drawImage(video, left, top, seen, seen, 0, 0, side, side);
  if (hat) context.drawImage(hat, 0, 0, side, side);
  return canvas.toDataURL("image/jpeg", QUALITY);
}

interface PhotoCameraProps {
  onPhoto: (photo: string) => void;
  onClose: () => void;
  onError: (error: unknown) => void;
}

/**
 * What the camera sees, as in a mirror, and the hats to try on. The photo
 * itself is not mirrored.
 */
export function PhotoCamera({ onPhoto, onClose, onError }: PhotoCameraProps) {
  const { t } = useT("common");
  const webcam = useRef<Webcam>(null);
  const drawing = useRef<HTMLImageElement>(null);
  const [hat, setHat] = useState<(typeof HATS)[number]>("none");

  const capture = () => {
    // The button is only there beside the video.
    const { video } = webcam.current as Webcam;
    const photo = takePhoto(video as HTMLVideoElement, drawing.current);
    if (photo) onPhoto(photo);
  };

  return (
    <div className="w-full flex flex-col items-center gap-3">
      <div className="relative w-full max-w-[240px] aspect-square bg-black rounded-2xl overflow-hidden border-2 border-cyan-500 shadow-lg shadow-cyan-900/30">
        <div className="absolute inset-0 -scale-x-100">
          <Webcam
            ref={webcam}
            // Not a square: some cameras squeeze their picture into one.
            videoConstraints={{ facingMode: "user" }}
            className="w-full h-full object-cover"
            onUserMediaError={onError}
          />
          {hat !== "none" && (
            <Image
              // A new image: an old one shows its hat until the next has come.
              key={hat}
              ref={drawing}
              {...drawingOf(hat)}
              onError={() => setHat("none")}
              className="absolute inset-0 w-full h-full"
            />
          )}
        </div>
        <button
          type="button"
          onClick={capture}
          className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-white p-3 rounded-full shadow-lg hover:scale-110 transition-transform"
          aria-label="Take Photo"
        >
          <div className="w-6 h-6 rounded-full border-2 border-slate-900" />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="absolute top-2 right-2 bg-black/50 text-white p-1 rounded-full"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="grid grid-cols-6 gap-1.5 w-full max-w-xs">
        {HATS.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => setHat(name)}
            aria-pressed={name === hat}
            title={t(`hats.${name}`)}
            className="aspect-square flex items-center justify-center rounded-lg overflow-hidden bg-slate-800 border-2 border-slate-700 aria-pressed:border-cyan-400 transition-colors"
          >
            {name === "none" ? (
              <Ban className="w-6 h-6 text-slate-400" />
            ) : (
              <Image
                {...drawingOf(name)}
                className="w-full h-full origin-top scale-125"
              />
            )}
          </button>
        ))}
      </div>
      <p className="text-sm text-slate-300">{t(`hats.${hat}`)}</p>
    </div>
  );
}
