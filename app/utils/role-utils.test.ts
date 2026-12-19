import { describe, expect, it } from "vitest";
import {
  getDefaultRoleCountsForPlayerCount,
  getRolesForPlayerCount,
  getRolesForRoleCounts,
  getShuffledRolesForRoleCounts,
  isValidComposition,
  isValidRoleCounts,
  sortPlayersWithSelfFirst,
} from "./role-utils";

describe("role-utils", () => {
  describe("getRolesForPlayerCount", () => {
    it.each([
      [5, 5],
      [6, 6],
      [7, 7],
      [8, 8],
      [9, 9],
      [10, 10],
      [11, 11],
      [12, 12],
      [13, 13],
      [14, 14],
      [20, 20],
      [21, 21],
      [31, 31],
    ])("returns %i roles for %i players", (count, expected) => {
      const roles = getRolesForPlayerCount(count);
      expect(roles).toHaveLength(expected);
      expect(roles).toContain("CULT_LEADER");
    });
  });

  describe("custom role counts", () => {
    it.each([
      [13, { SAILOR: 6, PIRATE: 5, CULT_LEADER: 1, CULTIST: 1 }],
      [14, { SAILOR: 7, PIRATE: 5, CULT_LEADER: 1, CULTIST: 1 }],
      [20, { SAILOR: 10, PIRATE: 8, CULT_LEADER: 1, CULTIST: 1 }],
      [21, { SAILOR: 10, PIRATE: 8, CULT_LEADER: 1, CULTIST: 2 }],
      [31, { SAILOR: 14, PIRATE: 13, CULT_LEADER: 1, CULTIST: 3 }],
    ])("scales the default composition for %i players", (count, expected) => {
      expect(getDefaultRoleCountsForPlayerCount(count)).toEqual(expected);
    });

    it("converts custom counts to an exact role pool", () => {
      const roleCounts = {
        SAILOR: 4,
        PIRATE: 2,
        CULT_LEADER: 1,
        CULTIST: 3,
      } as const;

      const roles = getRolesForRoleCounts(roleCounts);
      expect(roles).toHaveLength(10);
      expect(isValidComposition(roles, 10, roleCounts)).toBe(true);
    });

    it("converts custom counts to a shuffled exact role pool", () => {
      const roleCounts = {
        SAILOR: 4,
        PIRATE: 2,
        CULT_LEADER: 1,
        CULTIST: 3,
      } as const;

      const roles = getShuffledRolesForRoleCounts(roleCounts);
      expect(isValidComposition(roles, 10, roleCounts)).toBe(true);
    });

    it("validates scalable defaults exactly for larger player counts", () => {
      const roles = getRolesForPlayerCount(13);
      const invalidRoles = [...roles];
      const sailorIndex = invalidRoles.indexOf("SAILOR");
      invalidRoles[sailorIndex] = "PIRATE";

      const counts = getDefaultRoleCountsForPlayerCount(13);
      expect(isValidComposition(roles, 13, counts)).toBe(true);
      expect(isValidComposition(invalidRoles, 13, counts)).toBe(false);
    });

    it("rejects custom counts with the wrong total or leader count", () => {
      expect(
        isValidRoleCounts(
          { SAILOR: 6, PIRATE: 3, CULT_LEADER: 1, CULTIST: 0 },
          10,
        ),
      ).toBe(true);
      expect(
        isValidRoleCounts(
          { SAILOR: 5, PIRATE: 3, CULT_LEADER: 0, CULTIST: 0 },
          10,
        ),
      ).toBe(false);
      expect(
        isValidRoleCounts(
          { SAILOR: 5, PIRATE: 2, CULT_LEADER: 1, CULTIST: 0 },
          10,
        ),
      ).toBe(false);
    });

    it("supports zero non-leader roles when the total is valid", () => {
      const roleCounts = {
        SAILOR: 0,
        PIRATE: 0,
        CULT_LEADER: 1,
        CULTIST: 0,
      } as const;

      expect(isValidRoleCounts(roleCounts, 1)).toBe(true);
      expect(getRolesForRoleCounts(roleCounts)).toEqual(["CULT_LEADER"]);
    });
  });

  describe("sortPlayersWithSelfFirst", () => {
    it("puts self first in the list", () => {
      const players = [
        { id: "p1", name: "Alpha" },
        { id: "p2", name: "Beta" },
        { id: "p3", name: "Gamma" },
      ];
      const sorted = sortPlayersWithSelfFirst(players, "p2");
      expect(sorted[0].id).toBe("p2");
    });

    it("sorts remaining players alphabetically by name", () => {
      const players = [
        { id: "p1", name: "Zebra" },
        { id: "p2", name: "Alpha" },
        { id: "p3", name: "Me" },
      ];
      const sorted = sortPlayersWithSelfFirst(players, "p3");
      expect(sorted[0].id).toBe("p3"); // Self first
      expect(sorted[1].id).toBe("p2"); // Alpha
      expect(sorted[2].id).toBe("p1"); // Zebra
    });

    it("does not mutate the original array", () => {
      const players = [
        { id: "p1", name: "Beta" },
        { id: "p2", name: "Alpha" },
      ];
      const original = [...players];
      sortPlayersWithSelfFirst(players, "p2");
      expect(players).toEqual(original);
    });

    it("works when self is already first", () => {
      const players = [
        { id: "p1", name: "Alpha" },
        { id: "p2", name: "Beta" },
      ];
      const sorted = sortPlayersWithSelfFirst(players, "p1");
      expect(sorted[0].id).toBe("p1");
      expect(sorted[1].id).toBe("p2");
    });
  });
});
