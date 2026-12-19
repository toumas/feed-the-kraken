import type { Role, RoleCounts } from "../types";

export const ROLE_KEYS: Role[] = ["SAILOR", "PIRATE", "CULT_LEADER", "CULTIST"];

function createRoleCounts(
  sailors: number,
  pirates: number,
  cultists: number,
): RoleCounts {
  return {
    SAILOR: sailors,
    PIRATE: pirates,
    CULT_LEADER: 1,
    CULTIST: cultists,
  };
}

/**
 * Returns the default role counts for a lobby of the given size.
 *
 * The 5-player composition keeps the board game's two variants, with the
 * rulebook's odds: of bags holding 3 Sailors and 2 Pirates one is removed at
 * random, so 2 Sailors and 2 Pirates play in 3 of 5 games. The server stores
 * the selected variant in the game context so it is not re-randomized
 * independently by different clients. Under five players, the Cult Leader
 * and Sailors.
 */
export function getDefaultRoleCountsForPlayerCount(count: number): RoleCounts {
  switch (count) {
    case 5:
      return Math.floor(Math.random() * 5) < 3
        ? createRoleCounts(2, 2, 0)
        : createRoleCounts(3, 1, 0);
    case 6:
      return createRoleCounts(3, 2, 0);
    case 7:
      return createRoleCounts(4, 2, 0);
    case 8:
      return createRoleCounts(4, 3, 0);
    case 9:
      return createRoleCounts(5, 3, 0);
    case 10:
      return createRoleCounts(5, 4, 0);
    case 11:
      return createRoleCounts(5, 4, 1);
    default: {
      if (count >= 12) {
        // Keep the 12-player composition as the base. Cultists are added at
        // 11, 21, 31, ... players. After reserving the Cult Leader and
        // Cultists, the first extra slot is Pirate, then Sailor, alternating.
        const cultists = Math.floor((count - 1) / 10);
        const nonCultistPlayers = count - 1 - cultists;
        const additionalNonCultistPlayers = nonCultistPlayers - 10;

        return createRoleCounts(
          6 + Math.floor(additionalNonCultistPlayers / 2),
          4 + Math.ceil(additionalNonCultistPlayers / 2),
          cultists,
        );
      }

      return createRoleCounts(Math.max(0, count - 1), 0, 0);
    }
  }
}

/** Converts a role-count configuration into a role pool. */
export function getRolesForRoleCounts(roleCounts: RoleCounts): Role[] {
  const roles: Role[] = [];

  for (const role of ROLE_KEYS) {
    for (let index = 0; index < roleCounts[role]; index += 1) {
      roles.push(role);
    }
  }

  return roles;
}

/** Converts role counts into a randomized role pool for automatic assignment. */
export function getShuffledRolesForRoleCounts(roleCounts: RoleCounts): Role[] {
  const roles = getRolesForRoleCounts(roleCounts);
  for (let index = roles.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [roles[index], roles[swapIndex]] = [roles[swapIndex], roles[index]];
  }
  return roles;
}

/**
 * Returns a role pool for a player count, optionally using an explicit
 * configuration instead of the default composition.
 */
export function getRolesForPlayerCount(
  count: number,
  roleCounts?: RoleCounts,
): Role[] {
  return getRolesForRoleCounts(
    roleCounts ?? getDefaultRoleCountsForPlayerCount(count),
  );
}

/** Returns the set of role types present in a role-count configuration. */
export function getPossibleRolesForRoleCounts(roleCounts: RoleCounts): Role[] {
  return ROLE_KEYS.filter((role) => roleCounts[role] > 0);
}

/** Returns the set of unique roles possible for a given player count. */
export function getPossibleRolesForPlayerCount(
  count: number,
  roleCounts?: RoleCounts,
): Role[] {
  return getPossibleRolesForRoleCounts(
    roleCounts ?? getDefaultRoleCountsForPlayerCount(count),
  );
}

/** Validates a role-count configuration for a specific player count. */
export function isValidRoleCounts(
  roleCounts: RoleCounts,
  playerCount: number,
): boolean {
  if (!Number.isInteger(playerCount) || playerCount < 0) return false;
  if (!roleCounts || typeof roleCounts !== "object") return false;
  if (Object.keys(roleCounts).length !== ROLE_KEYS.length) return false;

  const hasValidNumbers = ROLE_KEYS.every(
    (role) => Number.isInteger(roleCounts[role]) && roleCounts[role] >= 0,
  );
  if (!hasValidNumbers) return false;

  if (roleCounts.CULT_LEADER !== 1) return false;

  const total = ROLE_KEYS.reduce((sum, role) => sum + roleCounts[role], 0);
  return total === playerCount;
}

/**
 * Validates a composition using the legacy board-game presets, or an exact
 * custom role-count configuration when one is provided.
 */
export function isValidComposition(
  roles: Role[],
  playerCount: number,
  expectedRoleCounts?: RoleCounts,
): boolean {
  if (!Number.isInteger(playerCount) || playerCount < 0) return false;
  if (!Array.isArray(roles) || roles.length !== playerCount) return false;

  const counts = roles.reduce(
    (acc, role) => {
      acc[role] = (acc[role] || 0) + 1;
      return acc;
    },
    {} as Record<Role, number>,
  );

  const sailorCount = counts.SAILOR || 0;
  const pirateCount = counts.PIRATE || 0;
  const cultLeaderCount = counts.CULT_LEADER || 0;
  const cultistCount = counts.CULTIST || 0;

  if (expectedRoleCounts) {
    if (!isValidRoleCounts(expectedRoleCounts, playerCount)) return false;

    return ROLE_KEYS.every(
      (role) => (counts[role] || 0) === expectedRoleCounts[role],
    );
  }

  // Cult Leader is always exactly one in the standard rules.
  if (cultLeaderCount !== 1) return false;

  switch (playerCount) {
    case 5:
      // (3 Sailors, 1 Pirate) OR (2 Sailors, 2 Pirates)
      return (
        (sailorCount === 3 && pirateCount === 1) ||
        (sailorCount === 2 && pirateCount === 2)
      );
    case 6:
      return sailorCount === 3 && pirateCount === 2;
    case 7:
      return sailorCount === 4 && pirateCount === 2;
    case 8:
      return sailorCount === 4 && pirateCount === 3;
    case 9:
      return sailorCount === 5 && pirateCount === 3;
    case 10:
      return sailorCount === 5 && pirateCount === 4;
    case 11:
      return sailorCount === 5 && pirateCount === 4 && cultistCount === 1;
    case 12:
      return sailorCount === 6 && pirateCount === 4 && cultistCount === 1;
    default:
      if (playerCount > 12) {
        return isValidComposition(
          roles,
          playerCount,
          getDefaultRoleCountsForPlayerCount(playerCount),
        );
      }
      return roles.length === playerCount;
  }
}

export function getRoleColor(role: Role | null): string {
  switch (role) {
    case "PIRATE":
      return "text-red-500";
    case "CULT_LEADER":
      return "text-amber-500";
    case "CULTIST":
      return "text-green-500";
    case "SAILOR":
      return "text-cyan-500";
    default:
      return "text-cyan-500";
  }
}

/**
 * Sorts players with the current player first, then alphabetically by name.
 */
export function sortPlayersWithSelfFirst<
  T extends { id: string; name: string },
>(players: T[], myPlayerId: string): T[] {
  return [...players].sort((a, b) => {
    if (a.id === myPlayerId) return -1;
    if (b.id === myPlayerId) return 1;
    return a.name.localeCompare(b.name);
  });
}
