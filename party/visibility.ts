import type {
  GameContext,
  GameSnapshot,
  Role,
  RoleSelectionStatus,
} from "./machine/types";

type State = { value: unknown; context: GameContext };

/** What one seat may see: the game state with others' hidden roles removed. */
export type SeatContext = Omit<
  GameContext,
  "initialGameState" | "roleSelectionStatus"
> & {
  roleSelectionStatus?: Omit<RoleSelectionStatus, "selections"> & {
    selections: Record<string, { role?: Role; confirmed: boolean }>;
  };
};
export type SeatView = { value: GameSnapshot["value"]; context: SeatContext };

/**
 * The snapshot one seat receives. Every client reads its own socket, so a
 * role appears here only when the rules let that player know it:
 * - everyone: their own current and original role and their own manual pick;
 * - a Pirate: who the original Pirates are;
 * - the Cult Leader: every convert, their pick and the ritual's result, and,
 *   while a Cult Cabin Search is active or completed, the officer claimants'
 *   roles;
 * - a converted player: the Cult Leader and their own conversion;
 * - the searcher of a Captain's Cabin Search: its result.
 * A connection without a seat sees no role. The initial deal kept for resets
 * never leaves the server.
 */
export function viewFor(seat: string | undefined, snapshot: State): SeatView {
  const {
    initialGameState: _,
    assignments,
    originalRoles,
    convertedPlayerIds,
    roleSelectionStatus,
    conversionStatus,
    captainCabinSearchStatus,
    cabinSearchStatus,
    ...shared
  } = snapshot.context;
  const me = shared.players.some((p) => p.id === seat) ? seat : undefined;
  const role = me ? assignments?.[me] : undefined;
  const leads = role === "CULT_LEADER";
  const turned = me !== undefined && convertedPlayerIds.includes(me);

  const current: Record<string, Role> = {};
  const original: Record<string, Role> = {};
  const reveal =
    (from: Record<string, Role> | undefined, to: typeof current) =>
    (id: string) => {
      const r = from?.[id];
      if (r) to[id] = r;
    };
  const learn = reveal(assignments, current);
  const recall = reveal(originalRoles, original);

  if (me) {
    learn(me);
    recall(me);
  }
  if (role === "PIRATE")
    for (const [id, r] of Object.entries(originalRoles ?? {}))
      if (r === "PIRATE") recall(id);
  if (leads) {
    convertedPlayerIds.forEach(learn);
    if (
      cabinSearchStatus?.state === "ACTIVE" ||
      cabinSearchStatus?.state === "COMPLETED"
    )
      for (const [id, claim] of Object.entries(cabinSearchStatus.claims))
        if (claim !== "CREW") learn(id);
  }
  if (turned)
    for (const [id, r] of Object.entries(assignments ?? {}))
      if (r === "CULT_LEADER") learn(id);

  const round = conversionStatus?.round;
  const result = round?.result;
  return {
    value: snapshot.value as GameSnapshot["value"],
    context: {
      ...shared,
      assignments: assignments && current,
      originalRoles: originalRoles && original,
      convertedPlayerIds: leads
        ? convertedPlayerIds
        : convertedPlayerIds.filter((id) => id === me),
      roleSelectionStatus: roleSelectionStatus && {
        ...roleSelectionStatus,
        selections: Object.fromEntries(
          Object.entries(roleSelectionStatus.selections).map(([id, s]) => [
            id,
            id === me ? s : { confirmed: s.confirmed },
          ]),
        ),
      },
      conversionStatus: round
        ? {
            ...conversionStatus,
            round: {
              ...round,
              leaderChoice: leads ? round.leaderChoice : null,
              result: result && {
                ...result,
                convertedPlayerId:
                  leads || result.convertedPlayerId === me
                    ? result.convertedPlayerId
                    : null,
              },
            },
          }
        : conversionStatus,
      captainCabinSearchStatus:
        captainCabinSearchStatus &&
        (captainCabinSearchStatus.searcherId === me
          ? captainCabinSearchStatus
          : { ...captainCabinSearchStatus, result: undefined }),
      cabinSearchStatus,
    },
  };
}

/** The message every client receives when the host starts the game. */
export function gameStarted(_snapshot: State) {
  return { type: "GAME_STARTED" };
}
