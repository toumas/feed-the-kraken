import { useEffect } from "react";
import { useGame } from "../context/GameContext";
import { useT } from "../i18n/client";
import { openRequest } from "../utils/voyage-actions";

/**
 * The table tells a player whose tap came just after another's request that
 * this one waits. The notice goes once the request is over.
 */
export function useWaiting() {
  const { lobby, error, setError } = useGame();
  const { t } = useT("common");
  const isWaiting = lobby !== null && openRequest(lobby) !== undefined;
  useEffect(() => {
    if (!isWaiting && error === t("game.requestWaiting")) setError(null);
  }, [isWaiting, error, setError, t]);
}
