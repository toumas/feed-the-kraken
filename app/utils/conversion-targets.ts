import type { LobbyState, Player } from "../types";

type ConversionState = Pick<
  LobbyState,
  "assignments" | "originalRoles" | "convertedPlayerIds"
>;

/** Original Cultists can learn the leader's identity once through conversion. */
export function isEligibleConversionTarget(
  state: ConversionState,
  player: Player,
): boolean {
  const alreadyConverted =
    state.convertedPlayerIds?.includes(player.id) ||
    (state.assignments?.[player.id] === "CULTIST" &&
      state.originalRoles?.[player.id] !== "CULTIST");
  return (
    !player.isEliminated &&
    !player.isUnconvertible &&
    !alreadyConverted &&
    state.assignments?.[player.id] !== "CULT_LEADER"
  );
}
