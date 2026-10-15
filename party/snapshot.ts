import type { Snapshot } from "xstate";
import { getDefaultRoleCountsForPlayerCount } from "../app/utils/role-utils";
import type { GameContext } from "./machine/types";

export function migratePersistedSnapshot(
  snapshot: Snapshot<unknown>,
): Snapshot<unknown> {
  const persisted = snapshot as unknown as Record<string, unknown> & {
    context?: Partial<GameContext>;
  };
  const context = persisted.context;

  if (
    !context ||
    (context.roleCounts && typeof context.roleCountsCustomized === "boolean")
  ) {
    return snapshot;
  }

  return {
    ...persisted,
    context: {
      ...context,
      roleCounts:
        context.roleCounts ??
        getDefaultRoleCountsForPlayerCount(context.players?.length ?? 0),
      roleCountsCustomized: context.roleCountsCustomized ?? false,
    },
  } as unknown as Snapshot<unknown>;
}
