import { useEffect, useState } from "react";
import type { VoyageResult } from "../types";

const KEY = "kraken_closed_results";

/** A result of the voyage, or why a role selection was called off. */
type News = VoyageResult | { kind: "picks"; at: number; reason: string };

/** News on the screen, until its player closes it. */
export type Unread<K extends News["kind"]> =
  | (Extract<News, { kind: K }> & { close: () => void })
  | undefined;

/**
 * Finds the oldest news of a kind that this phone's player has yet to close.
 * What is closed stays closed across page reloads. Each is
 * known by when it came, so a phone that slept through one still tells it from
 * the last one like it.
 */
export function useUnread(news: News[]) {
  const [closed, setClosed] = useState<number[]>(() =>
    // The server renders the page too, and has no storage.
    typeof window === "undefined"
      ? []
      : JSON.parse(localStorage.getItem(KEY) ?? "[]"),
  );
  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(closed));
  }, [closed]);
  return <K extends News["kind"]>(kind: K): Unread<K> => {
    const oldest = news.find(
      (r): r is Extract<News, { kind: K }> =>
        r.kind === kind && !closed.includes(r.at),
    );
    return (
      oldest && { ...oldest, close: () => setClosed([...closed, oldest.at]) }
    );
  };
}
