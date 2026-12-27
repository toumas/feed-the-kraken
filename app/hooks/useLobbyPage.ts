import { useEffect, useSyncExternalStore } from "react";
import { useGame } from "../context/GameContext";
import { useLocalizedRouter } from "./useLocalizedRouter";

const never = () => () => {};

/**
 * Keeps the player on the page where their lobby is, and says whether this is
 * it. With no lobby, none to wait for and nothing to read about it, that is
 * the home page. The server cannot know, so its page and the first one here,
 * which must agree, are of a phone that is still connecting.
 */
export function useLobbyPage(page: "/lobby" | "/game") {
  const { lobby, isConnecting, error } = useGame();
  const router = useLocalizedRouter();
  const waits = isConnecting || error !== null;
  const place = lobby
    ? lobby.status === "PLAYING"
      ? "/game"
      : "/lobby"
    : waits
      ? page
      : "/";
  useEffect(() => {
    // Back must not return to a page without a lobby.
    if (place === "/") router.replace(place);
    else if (place !== page) router.push(place);
  }, [place, page, router]);
  const isKnown = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  return place === page || !isKnown;
}
