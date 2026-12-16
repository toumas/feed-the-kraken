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

// Offline officers retain their claims but only online survivors owe one.
export function isCabinSetupComplete(
  players: Player[],
  claims: Record<string, CabinRole>,
): boolean {
  return players.every(
    (p) => p.isEliminated || !p.isOnline || Object.hasOwn(claims, p.id),
  );
}
