import type { CabinRole } from "./types";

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
