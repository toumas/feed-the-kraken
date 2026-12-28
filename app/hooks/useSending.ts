import { useRef, useState } from "react";

const THANKS = 2000;

/**
 * What becomes of something the player sends from a window. Once it has
 * arrived, the window thanks them and closes by itself, unless they were first:
 * the next time it opens, it owes nothing to the last.
 */
export function useSending(onClose: () => void) {
  const [status, setStatus] = useState<
    "idle" | "submitting" | "success" | "error"
  >("idle");
  const thanks = useRef<ReturnType<typeof setTimeout>>(undefined);

  const close = () => {
    clearTimeout(thanks.current);
    setStatus("idle");
    onClose();
  };

  return {
    status,
    /** Says whether it arrived. */
    send: async (request: () => Promise<Response>) => {
      setStatus("submitting");
      const arrived = await request().then(
        ({ ok }) => ok,
        () => false,
      );
      setStatus(arrived ? "success" : "error");
      if (arrived) thanks.current = setTimeout(close, THANKS);
      return arrived;
    },
    /** Closes the window, though not while something is on its way. */
    dismiss: () => {
      if (status !== "submitting") close();
    },
  };
}
