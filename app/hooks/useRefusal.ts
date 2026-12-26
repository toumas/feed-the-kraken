import { useEffect, useState } from "react";

/**
 * The notice of a tap that could not do what it is for. `reason` says why the
 * tap would be refused now, if it would. The notice goes when its player
 * closes it, when that reason no longer holds, and with its screen.
 */
export function useRefusal(reason: string | null) {
  const [told, setTold] = useState<string | null>(null);
  if (told !== null && told !== reason) setTold(null);
  useEffect(() => () => setTold(null), []);
  return {
    notice: told,
    close: () => setTold(null),
    /** Refuses the tap if there is a reason to, and says whether it did. */
    refuse: () => {
      setTold(reason);
      return reason !== null;
    },
  };
}
