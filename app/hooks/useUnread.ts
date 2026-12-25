import { useEffect, useState } from "react";
import type { VoyageResult } from "../types";

const KEY = "kraken_closed_results";

/** A result on the screen, until its player closes it. */
export type Unread<K extends VoyageResult["kind"]> =
  | (Extract<VoyageResult, { kind: K }> & { close: () => void })
  | undefined;

/**
 * Finds the oldest of the voyage's results of a kind that this phone's player
 * has yet to close. A closed result stays closed across page reloads. Each is
 * known by when it came, so a phone that slept through one still tells it from
 * the last one like it.
 */
export function useUnread(results: VoyageResult[] = []) {
  const [closed, setClosed] = useState<number[]>(() =>
    // The server renders the page too, and has no storage.
    typeof window === "undefined"
      ? []
      : JSON.parse(localStorage.getItem(KEY) ?? "[]"),
  );
  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(closed));
  }, [closed]);
  return <K extends VoyageResult["kind"]>(kind: K): Unread<K> => {
    const oldest = results.find(
      (r): r is Extract<VoyageResult, { kind: K }> =>
        r.kind === kind && !closed.includes(r.at),
    );
    return (
      oldest && { ...oldest, close: () => setClosed([...closed, oldest.at]) }
    );
  };
}
