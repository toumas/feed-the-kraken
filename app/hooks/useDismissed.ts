import { useEffect, useState } from "react";

/**
 * Whether the player has closed a result window, kept across page reloads.
 * Each window needs a name of its own: two that share one cannot be told
 * apart after a reload.
 */
export function useDismissed(name: string) {
  const key = `kraken_${name}_dismissed`;
  const state = useState(
    // The server renders the page too, and has no storage.
    () => typeof window !== "undefined" && localStorage.getItem(key) === "true",
  );
  const [dismissed] = state;
  useEffect(() => {
    localStorage.setItem(key, String(dismissed));
  }, [key, dismissed]);
  return state;
}
