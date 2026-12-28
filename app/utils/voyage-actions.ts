import type { LobbyState } from "../types";

/** The screens on which a player asks the table for an action. */
export type ActionScreen =
  | "CABIN_SEARCH"
  | "FEED_KRAKEN"
  | "FLOGGING"
  | "OFF_WITH_TONGUE"
  | "DENIAL";

/** Whether the voyage has had all it may of an action. */
export function isUsedUp(lobby: LobbyState, action: ActionScreen): boolean {
  switch (action) {
    case "CABIN_SEARCH":
      return (lobby.cabinSearchCount ?? 0) >= 2;
    case "FEED_KRAKEN":
      return (lobby.feedTheKrakenCount ?? 0) >= 2;
    case "FLOGGING":
      return lobby.isFloggingUsed === true;
    case "OFF_WITH_TONGUE":
      return lobby.isOffWithTongueUsed === true;
    case "DENIAL":
      return false;
  }
}

/** The request that waits for a player's answer. The table takes one. */
export const openRequest = (
  lobby: Pick<
    LobbyState,
    | "feedTheKrakenStatus"
    | "floggingStatus"
    | "offWithTongueStatus"
    | "captainCabinSearchStatus"
  >,
) =>
  [
    lobby.feedTheKrakenStatus,
    lobby.floggingStatus,
    lobby.offWithTongueStatus,
    lobby.captainCabinSearchStatus,
  ].find((request) => request?.state === "PENDING");

/** The voyage is over once the Cult Leader has been fed to the Kraken. */
export const hasCultWon = ({ results }: LobbyState) =>
  (results ?? []).some((r) => r.kind === "feeding" && r.cultVictory);
