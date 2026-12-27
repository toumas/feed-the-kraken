import type {
  GameContext,
  GameSnapshot,
  Role,
  RoleSelectionStatus,
} from "./machine/types";

type State = { value: unknown; context: GameContext };

/**
 * What one seat may see: the game state with others' hidden roles removed.
 * A role the seat may not know is absent; an entry left undefined never
 * reaches the client, because the view travels as JSON.
 */
type Known = Partial<Record<string, Role>>;
export type SeatContext = Omit<
  GameContext,
  "initialGameState" | "roleSelectionStatus" | "assignments" | "originalRoles"
> & {
  assignments?: Known;
  originalRoles?: Known;
  roleSelectionStatus?: Omit<RoleSelectionStatus, "selections"> & {
    selections: Record<string, { role?: Role; confirmed: boolean }>;
  };
};
export type SeatView = { value: GameSnapshot["value"]; context: SeatContext };

/**
 * The snapshot one seat receives. Every client reads its own socket, so a
 * role appears here only when the rules let that player know it:
 * - everyone: their own current and original role and their own manual pick,
 *   the whole composition of a manual deal and who has confirmed (not what
 *   others picked or which roles remain);
 * - a Pirate: who the original Pirates are;
 * - the Cult Leader: every convert, their pick and the ritual's result, and,
 *   while a Cult Cabin Search is active or completed, the officer claimants'
 *   roles;
 * - a converted player: the Cult Leader and their own conversion;
 * - the searcher of a Captain's Cabin Search: its result.
 * An answer that somebody declined is for the player who asked.
 * Of the quizzes of the Cult's Conversion, Guns Stash and Cabin Search, each
 * seat sees only its own question, answer and result.
 * A connection without a seat, or whose player left the roster, sees no role. The initial deal kept for resets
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
    gunsStashStatus,
    results,
    ...shared
  } = snapshot.context;
  const me = shared.players.some((p) => p.id === seat) ? seat : undefined;
  const role = me ? assignments?.[me] : undefined;
  const leads = role === "CULT_LEADER";
  const turned = me !== undefined && convertedPlayerIds.includes(me);
  // Every seat answers a quiz but the Cult Leader, so another seat's
  // question, answer or result would name the Cult Leader.
  const own = <E extends Record<string, unknown> | undefined>(entries: E) =>
    entries &&
    (Object.fromEntries(
      Object.entries(entries).filter(([id]) => id === me),
    ) as E);
  const mine = (ids: string[]) => ids.filter((id) => id === me);

  const current: Known = {};
  const original: Known = {};
  const reveal = (from: Known | undefined, to: Known) => (id: string) => {
    to[id] = from?.[id];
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
      results: results.filter(
        (r) =>
          (r.kind !== "search" || r.searcherId === me) &&
          (r.kind !== "denied" || r.to === me),
      ),
      convertedPlayerIds: leads
        ? convertedPlayerIds
        : convertedPlayerIds.filter((id) => id === me),
      // Another player's pick changes nothing a seat receives: the pool is
      // the whole composition (picks never take from it), and others appear
      // only once they confirm.
      roleSelectionStatus: roleSelectionStatus && {
        ...roleSelectionStatus,
        selections: Object.fromEntries(
          Object.entries(roleSelectionStatus.selections).flatMap<
            [string, { role?: Role; confirmed: boolean }]
          >(([id, s]) =>
            id === me
              ? [[id, s]]
              : s.confirmed
                ? [[id, { confirmed: true }]]
                : [],
          ),
        ),
      },
      conversionStatus: round
        ? {
            ...conversionStatus,
            round: {
              ...round,
              leaderChoice: leads ? round.leaderChoice : null,
              playerQuestions: own(round.playerQuestions),
              playerAnswers: own(round.playerAnswers),
              result: result && {
                correctAnswers: mine(result.correctAnswers),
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
      cabinSearchStatus: cabinSearchStatus && {
        ...cabinSearchStatus,
        playerQuestions: own(cabinSearchStatus.playerQuestions),
        playerAnswers: own(cabinSearchStatus.playerAnswers),
        result: cabinSearchStatus.result && {
          correctAnswers: mine(cabinSearchStatus.result.correctAnswers),
        },
      },
      gunsStashStatus: gunsStashStatus && {
        ...gunsStashStatus,
        playerQuestions: own(gunsStashStatus.playerQuestions),
        playerAnswers: own(gunsStashStatus.playerAnswers),
        results: gunsStashStatus.results && {
          correctAnswers: mine(gunsStashStatus.results.correctAnswers),
        },
      },
    },
  };
}

/** The message every client receives when the host starts the game. */
export function gameStarted(_snapshot: State) {
  return { type: "GAME_STARTED" };
}
