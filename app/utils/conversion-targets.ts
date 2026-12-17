import type { LobbyState, Player } from "../types";

type ConversionState = Pick<
  LobbyState,
  "assignments" | "originalRoles" | "convertedPlayerIds"
>;

/**
 * Original Cultists can learn the leader's identity once through conversion.
 * Every conversion is recorded in convertedPlayerIds, which the Cult Leader's
 * view carries in full, so a seat's current role never decides it: the
 * leader may know an unconverted original Cultist's role without knowing it
 * is original.
 */
export function isEligibleConversionTarget(
  state: ConversionState,
  player: Player,
): boolean {
  return (
    !player.isEliminated &&
    !player.isUnconvertible &&
    !state.convertedPlayerIds?.includes(player.id) &&
    state.assignments?.[player.id] !== "CULT_LEADER"
  );
}
