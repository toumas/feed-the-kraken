import { useState } from "react";
import { useT } from "../i18n/client";
import { MIN_PLAYERS, type RoleCounts } from "../types";
import { isValidRoleCounts } from "../utils/role-utils";
import { useRefusal } from "./useRefusal";

/**
 * The host's tap on Start: the voyage begins, or `notice` says why not. The
 * counts are those on the screen, which the table has by the time it hears of
 * the tap. If the crew changes meanwhile, the table turns the tap down, and
 * the reason shows as soon as the phone hears of the change.
 */
export function useStart(
  counts: RoleCounts,
  playerCount: number,
  /** Says whether the tap went. */
  onStart: () => boolean,
) {
  const { t } = useT("common");
  const [hasAsked, setHasAsked] = useState(false);
  const reason =
    playerCount < MIN_PLAYERS
      ? t("lobby.minPlayers", { min: MIN_PLAYERS })
      : isValidRoleCounts(counts, playerCount)
        ? null
        : t("lobby.invalidRoleCounts");
  const { notice, close, refuse } = useRefusal(reason);
  if (hasAsked && reason) {
    setHasAsked(false);
    refuse();
  }

  return {
    canStart: reason === null,
    notice,
    close,
    start: () => {
      if (!refuse()) setHasAsked(onStart());
    },
  };
}
