import type { CabinRole, Player } from "./types";

export function isCabinRoleClaimedByOther(
  claims: Record<string, CabinRole>,
  playerId: string,
  role: CabinRole,
): boolean {
  return (
    role !== "CREW" &&
    Object.entries(claims).some(
      ([claimantId, claimedRole]) =>
        claimantId !== playerId && claimedRole === role,
    )
  );
}

// Every survivor owes a claim, online or not: the setup waits for an offline
// player to come back and claim, and keeps any claim they already made.
export function isCabinSetupComplete(
  players: Player[],
  claims: Record<string, CabinRole>,
): boolean {
  return players.every((p) => p.isEliminated || Object.hasOwn(claims, p.id));
}
