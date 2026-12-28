import { useState } from "react";

/** By the browser's own error. With any other, there is a camera. */
const PROBLEMS: Record<string, string | undefined> = {
  NotAllowedError: "profile.cameraDeniedHelp",
  SecurityError: "profile.cameraDeniedHelp",
  NotFoundError: "profile.cameraNotFound",
};

/** The camera on the page: whether it is open, or what kept it from opening. */
export function useCamera() {
  const [isOpen, setIsOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const fail = (error: unknown) => {
    setIsOpen(false);
    setProblem(
      PROBLEMS[(error as DOMException).name] ?? "profile.cameraFailed",
    );
  };

  const open = async () => {
    let missing: string | null = null;
    if (!navigator.mediaDevices?.getUserMedia)
      missing = "profile.cameraNotSupported";
    // Camera access is unavailable to pages served over plain HTTP on mobile
    // browsers, even when the browser has camera permission enabled.
    if (window.isSecureContext === false)
      missing = "profile.cameraRequiresHttps";
    setProblem(missing);
    if (missing) return;
    try {
      // The browser asks the player now, before the page shows the camera,
      // which then opens a stream of its own.
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user" },
      });
      for (const track of stream.getTracks()) track.stop();
      setIsOpen(true);
    } catch (error) {
      fail(error);
    }
  };

  return { isOpen, problem, open, fail, close: () => setIsOpen(false) };
}
