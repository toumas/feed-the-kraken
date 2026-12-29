import { X } from "lucide-react";
import { useRef } from "react";
import Webcam from "react-webcam";

/** Sharp at the largest size that a page shows a photo in. */
const MAX_SIDE = 512;
/** At this size, keeps even the busiest picture within the server's limit. */
const QUALITY = 0.7;

/** The middle square of what the camera sees, once it sees anything. */
function takePhoto(video: HTMLVideoElement) {
  const { videoWidth, videoHeight } = video;
  const seen = Math.min(videoWidth, videoHeight);
  if (!seen) return;
  const canvas = document.createElement("canvas");
  const side = Math.min(seen, MAX_SIDE);
  canvas.width = side;
  canvas.height = side;
  const left = (videoWidth - seen) / 2;
  const top = (videoHeight - seen) / 2;
  const context = canvas.getContext("2d") as CanvasRenderingContext2D;
  context.drawImage(video, left, top, seen, seen, 0, 0, side, side);
  return canvas.toDataURL("image/jpeg", QUALITY);
}

interface PhotoCameraProps {
  onPhoto: (photo: string) => void;
  onClose: () => void;
  onError: (error: unknown) => void;
}

/** What the camera sees, as in a mirror. The photo itself is not mirrored. */
export function PhotoCamera({ onPhoto, onClose, onError }: PhotoCameraProps) {
  const webcam = useRef<Webcam>(null);

  const capture = () => {
    // The button is only there beside the video.
    const { video } = webcam.current as Webcam;
    const photo = takePhoto(video as HTMLVideoElement);
    if (photo) onPhoto(photo);
  };

  return (
    <div className="relative w-full max-w-[240px] aspect-square bg-black rounded-2xl overflow-hidden border-2 border-cyan-500 shadow-lg shadow-cyan-900/30">
      <Webcam
        ref={webcam}
        mirrored
        // Not a square: some cameras squeeze their picture into one.
        videoConstraints={{ facingMode: "user" }}
        className="w-full h-full object-cover"
        onUserMediaError={onError}
      />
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
  );
}
