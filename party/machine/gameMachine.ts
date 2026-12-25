/**
 * XState V5 Game Machine Definition
 *
 * Main state machine for the Feed the Kraken game.
 * Server-side authoritative state management.
 *
 * In XState v5, we define actions inline in the setup() configuration
 * to ensure proper type inference. Rules an oracle owns are named functions
 * above the setup, which narrows events before calling them.
 */

import { and, assign, or, setup } from "xstate";
import { QUIZ_QUESTIONS } from "@/app/data/quiz";
import { isEligibleConversionTarget } from "@/app/utils/conversion-targets";
import {
  getDefaultRoleCountsForPlayerCount,
  getRolesForRoleCounts,
  getShuffledRolesForRoleCounts,
  isRoleCounts,
  isValidComposition,
  isValidRoleCounts,
} from "@/app/utils/role-utils";
import {
  isCabinRoleClaimedByOther,
  isCabinSetupComplete,
} from "./cabin-claims";
import { BOT_ID_PREFIX, MIN_PLAYERS, quizDuration } from "./constants";
import { isAsker, isPromptedPlayer } from "./prompts";
import type {
  CabinRole,
  CabinSearchStatus,
  CaptainCabinSearchStatus,
  ConversionRound,
  ConversionStatus,
  FeedTheKrakenStatus,
  FloggingStatus,
  GameContext,
  GameEvent,
  GunsStashStatus,
  KickPlayerEvent,
  Player,
  Role,
  RoleCounts,
  RoleSelectionStatus,
  SetRoleCountsEvent,
  SetRoleDistributionModeEvent,
  UpdateProfileEvent,
} from "./types";

// =============================================================================
// Helper Functions
// =============================================================================

/** A seat as every voyage deals it: in the game, convertible, tongue intact. */
const FRESH_SEAT = {
  isEliminated: false,
  isUnconvertible: false,
  notRole: null,
  hasTongue: true,
} satisfies Partial<Player>;

/** A new seat: the profile it joined with, Online, and fresh. */
function createPlayer(
  id: string,
  name: string,
  photoUrl: string | null,
  isHost: boolean,
): Player {
  return { id, name, photoUrl, isHost, isOnline: true, ...FRESH_SEAT };
}

const LOST_SEAT_ROLES = ["SAILOR", "PIRATE", "CULTIST"] as const;

/**
 * Edited counts follow the crew: each new seat is a Sailor, and each lost
 * seat takes a Sailor, else a Pirate, else a Cultist, never the Cult Leader.
 */
function adjustRoleCountsForPlayerCount(
  roleCounts: RoleCounts,
  playerCountDelta: number,
): RoleCounts {
  const counts = {
    ...roleCounts,
    SAILOR: roleCounts.SAILOR + Math.max(0, playerCountDelta),
  };
  for (let lost = -playerCountDelta; lost > 0; lost--) {
    const role = LOST_SEAT_ROLES.find((r) => counts[r] > 0);
    if (!role) break;
    counts[role]--;
  }
  return counts;
}

/** Whether every seat has confirmed a pick that matches the role counts. */
function picksDealt(
  status: RoleSelectionStatus,
  players: Player[],
  counts: RoleCounts,
): boolean {
  const picks = players.map((p) => status.selections[p.id]);
  return (
    picks.every((s) => s?.confirmed === true) &&
    isValidComposition(
      picks.map((s) => s.role),
      players.length,
      counts,
    )
  );
}

/**
 * Records a confirmation. When it is the last one and the picks do not match
 * the role counts, every pick is cleared and everyone chooses again. Nobody
 * is told which role clashed, since a phone on the table would show what its
 * player tried.
 */
function confirmPick(
  status: RoleSelectionStatus,
  players: Player[],
  counts: RoleCounts,
  playerId: string,
): RoleSelectionStatus {
  const next = {
    ...status,
    selections: {
      ...status.selections,
      [playerId]: { ...status.selections[playerId], confirmed: true },
    },
  };
  const everyone = players.every((p) => next.selections[p.id]?.confirmed);
  return everyone && !picksDealt(next, players, counts)
    ? { ...status, selections: {}, unmatched: true }
    : next;
}

/**
 * A manual start: every seat picks from the counts, nothing picked yet. The
 * pool stays the whole composition: viewFor sends every phone that, never
 * which roles others took.
 */
function openRoleSelection(counts: RoleCounts): RoleSelectionStatus {
  return {
    state: "SELECTING",
    availableRoles: [...getRolesForRoleCounts(counts)],
    selections: {},
  };
}

/** A seat's new pick, unconfirmed until the seat confirms it. */
function pickRole(
  status: RoleSelectionStatus,
  playerId: string,
  role: Role,
): RoleSelectionStatus {
  if (status.selections[playerId]?.role === role) return status;
  return {
    ...status,
    selections: {
      ...status.selections,
      [playerId]: { role, confirmed: false },
    },
  };
}

/**
 * A cancel sends everyone back to the lobby, telling them who cancelled.
 * Only a player in the game may cancel (the isInGame guard).
 */
function cancelPicks(
  status: RoleSelectionStatus,
  players: Player[],
  playerId: string,
): RoleSelectionStatus {
  const { name } = players.find((p) => p.id === playerId) as Player;
  return {
    ...status,
    state: "CANCELLED",
    cancellationReason: `actions.cancelledByPlayer|name:${name}`,
  };
}

function getRoleCountsForNextPlayerCount(
  context: GameContext,
  nextPlayerCount: number,
): RoleCounts {
  if (context.roleCountsCustomized) {
    return adjustRoleCountsForPlayerCount(
      context.roleCounts,
      nextPlayerCount - context.players.length,
    );
  }

  return getDefaultRoleCountsForPlayerCount(nextPlayerCount);
}

/** The lobby's new seats, with the role counts that follow them. */
function seat(context: GameContext, players: Player[]) {
  return {
    players,
    roleCounts: getRoleCountsForNextPlayerCount(context, players.length),
  };
}

/**
 * A player leaves. The first remaining seat hosts when the host leaves. An
 * emptied lobby keeps its counts: nobody holds a seat to see them, and
 * CREATE_LOBBY sets the table's again.
 */
function unseat(context: GameContext, playerId: string) {
  const players = context.players.filter((p) => p.id !== playerId);
  if (
    players.length > 0 &&
    context.players.find((p) => p.id === playerId)?.isHost
  ) {
    players[0] = { ...players[0], isHost: true };
  }
  return seat(context, players);
}

/**
 * A bot takes the first `bot-<n>` no seat holds, so no two seats share an
 * ID, and is named Bot <n> after it.
 */
function seatBot(context: GameContext) {
  const taken = new Set(context.players.map((p) => p.id));
  let n = 1;
  while (taken.has(`${BOT_ID_PREFIX}${n}`)) n++;
  return seat(context, [
    ...context.players,
    createPlayer(`${BOT_ID_PREFIX}${n}`, `Bot ${n}`, null, false),
  ]);
}

const isHostId = (context: GameContext, playerId: string | undefined) =>
  context.players.some((p) => p.isHost && p.id === playerId);

/** The host may edit the counts to whole non-negative numbers with one Cult Leader. */
function canSetRoleCounts(
  context: GameContext,
  { playerId, counts }: { playerId: string; counts: RoleCounts | null },
) {
  return isHostId(context, playerId) && isRoleCounts(counts);
}

const tableRoleCounts = (context: GameContext) => ({
  roleCounts: getDefaultRoleCountsForPlayerCount(context.players.length),
  roleCountsCustomized: false,
});

/** Only the host sets the mode, and Start knows only these two. */
const canSetMode = (
  context: GameContext,
  { playerId, mode }: SetRoleDistributionModeEvent,
) => isHostId(context, playerId) && (mode === "manual" || mode === "automatic");

/**
 * Only the host starts, with enough seats and counts that fit them. Stored
 * counts are always whole numbers with one Cult Leader: the table's, or an
 * edit canSetRoleCounts accepted.
 */
function canStart(
  context: GameContext,
  event: GameEvent,
  mode: GameContext["roleDistributionMode"],
) {
  return (
    "playerId" in event &&
    isHostId(context, event.playerId) &&
    context.players.length >= MIN_PLAYERS &&
    isValidRoleCounts(context.roleCounts, context.players.length) &&
    context.roleDistributionMode === mode
  );
}

function canKickPlayer(
  context: GameContext,
  { playerId, targetPlayerId }: { playerId: string; targetPlayerId: string },
) {
  const target = context.players.find((p) => p.id === targetPlayerId);
  return isHostId(context, playerId) && target !== undefined && !target.isHost;
}

/** A player's own new name and photo; nobody else's seat changes. */
function setProfile(
  context: GameContext,
  { playerId, name, photoUrl }: Omit<UpdateProfileEvent, "type">,
) {
  return {
    players: context.players.map((p) =>
      p.id === playerId ? { ...p, name, photoUrl } : p,
    ),
  };
}

/** What a voyage changes besides roles and seats, as it stands at the start. */
const VOYAGE_START = {
  isFloggingUsed: false,
  isGunsStashUsed: false,
  isCultCabinSearchUsed: false,
  isOffWithTongueUsed: false,
  conversionCount: 0,
  feedTheKrakenCount: 0,
  cabinSearchCount: 0,
  convertedPlayerIds: [],
  conversionStatus: undefined,
  cabinSearchStatus: undefined,
  captainCabinSearchStatus: undefined,
  gunsStashStatus: undefined,
  floggingStatus: undefined,
  feedTheKrakenStatus: undefined,
  offWithTongueStatus: undefined,
} satisfies Partial<GameContext>;

const freshSeat = (player: Player): Player => ({ ...player, ...FRESH_SEAT });

/**
 * A voyage begins with these roles and a Captain drawn among the seats, and
 * nothing of a cancelled role selection.
 * originalRoles keeps the deal for RESET_GAME: only the deal and Back to
 * Lobby write it. The seats need no copy: a voyage starts from the lobby,
 * where the initial context and backToLobby leave every seat fresh and
 * nothing of an earlier voyage.
 */
function beginVoyage(context: GameContext, assignments: Record<string, Role>) {
  return {
    assignments,
    captainId:
      context.players[Math.floor(Math.random() * context.players.length)].id,
    originalRoles: { ...assignments },
    roleSelectionStatus: undefined,
  };
}

/** Shuffles the role counts into the seats. */
function dealRoles(context: GameContext) {
  const shuffled = getShuffledRolesForRoleCounts(context.roleCounts);
  return beginVoyage(
    context,
    Object.fromEntries(context.players.map((p, i) => [p.id, shuffled[i]])),
  );
}

/**
 * Deals the roles the seats picked and confirmed. Runs only once
 * allRolesConfirmed holds, which needs a role selection.
 */
function dealSelectedRoles(context: GameContext) {
  const status = context.roleSelectionStatus as RoleSelectionStatus;
  return {
    ...beginVoyage(
      context,
      Object.fromEntries(
        Object.entries(status.selections).map(([id, s]) => [id, s.role]),
      ),
    ),
    roleSelectionStatus: { ...status, state: "COMPLETED" as const },
  };
}

/**
 * RESET_GAME: the voyage's dealt roles and Captain, every seat back in the
 * game as dealt, and nothing else of the voyage kept.
 */
function resetVoyage(context: GameContext) {
  return {
    ...VOYAGE_START,
    assignments: { ...context.originalRoles },
    players: context.players.map(freshSeat),
  };
}

/**
 * BACK_TO_LOBBY: every seat fresh and without a role, and nothing of the
 * voyage kept.
 */
function endVoyage(context: GameContext) {
  return {
    ...VOYAGE_START,
    assignments: undefined,
    originalRoles: undefined,
    captainId: undefined,
    roleSelectionStatus: undefined,
    players: context.players.map(freshSeat),
  };
}

// A ritual, quiz, request, search, stash or pick still waiting on the table.
const isOpen = ({ state }: { state: string }) =>
  state !== "COMPLETED" && state !== "CANCELLED";

/**
 * LEAVE_LOBBY during a voyage: the player is gone at once, and whatever
 * waited on the table is cancelled as its own cancel would cancel it,
 * naming who left. Nobody who has left answers anything, so it would
 * otherwise wait for good.
 */
function walkOut(context: GameContext, playerId: string): Partial<GameContext> {
  const { players } = context;
  const { name } = players.find((p) => p.id === playerId) as Player;
  const picks = context.roleSelectionStatus;
  const ritual = context.conversionStatus;
  const cabin = context.cabinSearchStatus;
  const guns = context.gunsStashStatus;
  const ask = context.feedTheKrakenStatus;
  // The Captain's search, flogging and Off with the Tongue are withdrawn.
  const withdraw = <T extends { state: string }>(status?: T) =>
    status && isOpen(status) ? undefined : status;
  return {
    ...unseat(context, playerId),
    ...(ask && isOpen(ask) && cancelFeedTheKraken(ask)),
    roleSelectionStatus:
      picks && isOpen(picks) ? cancelPicks(picks, players, playerId) : picks,
    conversionStatus:
      ritual && isOpen(ritual)
        ? {
            ...ritual,
            state: "CANCELLED",
            cancellationReason: `actions.cancelledByPlayer|name:${name}`,
          }
        : ritual,
    cabinSearchStatus:
      cabin && isOpen(cabin) ? cancelCabinSearch(cabin, name) : cabin,
    gunsStashStatus: guns && isOpen(guns) ? cancelGunsStash(guns, name) : guns,
    captainCabinSearchStatus: withdraw(context.captainCabinSearchStatus),
    floggingStatus: withdraw(context.floggingStatus),
    offWithTongueStatus: withdraw(context.offWithTongueStatus),
  };
}

// =============================================================================
// Initial Context
// =============================================================================

const initialContext: GameContext = {
  code: "",
  players: [],
  roleDistributionMode: "automatic",
  roleCounts: {
    SAILOR: 0,
    PIRATE: 0,
    CULT_LEADER: 1,
    CULTIST: 0,
  },
  roleCountsCustomized: false,
  isFloggingUsed: false,
  isGunsStashUsed: false,
  isCultCabinSearchUsed: false,
  isOffWithTongueUsed: false,
  conversionCount: 0,
  feedTheKrakenCount: 0,
  cabinSearchCount: 0,
  convertedPlayerIds: [],
};

// =============================================================================
// Machine Setup with Inline Actions for Type Safety
// =============================================================================

// Rules the oracles own are named functions, so the gap check can find them.
// The setup below narrows events and statuses before calling them.

function setOnline(players: Player[], playerId: string, isOnline: boolean) {
  return players.map((p) => (p.id === playerId ? { ...p, isOnline } : p));
}

/**
 * Whether the Cult Leader still plays. Without one, eliminated or gone from
 * the voyage, a ritual converts nobody and a stash hands out no guns.
 */
const hasCultLeader = (players: Player[], assignments: Record<string, Role>) =>
  players.some((p) => assignments[p.id] === "CULT_LEADER" && !p.isEliminated);

/** Only the Cult Leader can choose, and only an eligible target. */
function pickConversionTarget(
  context: GameContext,
  assignments: Record<string, Role>,
  round: ConversionRound,
  playerId: string,
  targetId: string,
): ConversionRound {
  if (assignments[playerId] !== "CULT_LEADER") return round;
  const target = context.players.find((player) => player.id === targetId);
  if (!target || !isEligibleConversionTarget(context, target)) return round;
  return { ...round, leaderChoice: targetId };
}

/**
 * Converts the leader's choice, or a random eligible target when the choice
 * is missing or no longer eligible. With no Cult Leader or nobody eligible,
 * the ritual converts nobody but still uses up a conversion.
 */
function completeConversion(
  context: GameContext,
  assignments: Record<string, Role>,
  status: ConversionStatus,
  round: ConversionRound,
  correctAnswers: string[],
): Partial<GameContext> {
  const eligible = hasCultLeader(context.players, assignments)
    ? context.players.filter((player) =>
        isEligibleConversionTarget(context, player),
      )
    : [];
  const target =
    eligible.find((player) => player.id === round.leaderChoice) ??
    eligible[Math.floor(Math.random() * eligible.length)];
  // A ritual that converts nobody still counts and scores its quiz, so no
  // phone shows that the leader is gone or the targets have run out.
  if (!target)
    return {
      conversionCount: context.conversionCount + 1,
      conversionStatus: {
        ...status,
        state: "COMPLETED",
        round: {
          ...round,
          result: { convertedPlayerId: null, correctAnswers },
        },
      },
    };
  return {
    assignments: { ...assignments, [target.id]: "CULTIST" },
    conversionCount: context.conversionCount + 1,
    // Track all converted players (including original Cultists who now know the leader)
    convertedPlayerIds: [...context.convertedPlayerIds, target.id],
    conversionStatus: {
      ...status,
      state: "COMPLETED",
      round: {
        ...round,
        leaderChoice: target.id, // Ensure leaderChoice is set for UI
        result: { convertedPlayerId: target.id, correctAnswers },
      },
    },
  };
}

/** A ritual waits for every player in the game to say yes; its starter has. */
function startRitual(initiatorId: string): ConversionStatus {
  return { initiatorId, responses: { [initiatorId]: true }, state: "PENDING" };
}

/**
 * An answer to a waiting ritual. A no cancels it and tells everyone who said
 * no; once every player in the game has said yes, the quiz starts with a
 * question for each of them. Only a player in the game answers (isInGame).
 */
function answerRitual(
  players: Player[],
  status: ConversionStatus,
  playerId: string,
  accept: boolean,
): ConversionStatus {
  const responses = { ...status.responses, [playerId]: accept };
  if (accept === false) {
    const { name } = players.find((p) => p.id === playerId) as Player;
    return {
      ...status,
      responses,
      state: "CANCELLED",
      cancellationReason: `actions.cancelledByPlayer|name:${name}`,
    };
  }
  const inGame = players.filter((p) => !p.isEliminated);
  if (!inGame.every((p) => responses[p.id] === true))
    return { ...status, responses };
  const startTime = Date.now();
  return {
    ...status,
    responses,
    state: "ACTIVE",
    round: {
      startTime,
      duration: quizDuration(),
      endTime: startTime + quizDuration(),
      playerQuestions: Object.fromEntries(
        inGame.map((p) => [
          p.id,
          Math.floor(Math.random() * QUIZ_QUESTIONS.length),
        ]),
      ),
      leaderChoice: null,
      playerAnswers: {},
    },
  };
}

/** A quiz answer: each player's last answer counts. */
function answerQuiz(
  round: ConversionRound,
  playerId: string,
  answer: string,
): ConversionRound {
  return {
    ...round,
    playerAnswers: { ...round.playerAnswers, [playerId]: answer },
  };
}

/** The players whose answer matches the question they were given. */
function scoreQuiz(
  playerQuestions: Record<string, number>,
  playerAnswers: Record<string, string>,
) {
  return Object.entries(playerAnswers)
    .filter(
      ([playerId, answerId]) =>
        QUIZ_QUESTIONS[playerQuestions[playerId]].correctAnswer === answerId,
    )
    .map(([playerId]) => playerId);
}

/**
 * Whether a request asks someone who can answer it: the asker and the target
 * are two different players still in the game, and the target of Off with the
 * Tongue still has a tongue. A request to anyone else would wait for an
 * answer that never comes, or spend the action on nobody.
 */
function canAsk({ players }: GameContext, event: TargetedRequest): boolean {
  const inGame = (p: Player) => !p.isEliminated;
  const asker = players.find((p) => p.id === event.playerId);
  const target = players.find((p) => p.id === event.targetPlayerId);
  return (
    asker !== undefined &&
    target !== undefined &&
    asker !== target &&
    inGame(asker) &&
    inGame(target) &&
    (event.type !== "OFF_WITH_TONGUE_REQUEST" || target.hasTongue)
  );
}

/**
 * Whether the sender is a player still in the game. An eliminated player is
 * gone for good: no play message of theirs changes the game.
 */
function isInGame({ players }: GameContext, playerId: string | undefined) {
  return players.some((p) => p.id === playerId && !p.isEliminated);
}

type RemovalRequest = Extract<
  GameEvent,
  {
    type:
      | "FLOGGING_REQUEST"
      | "FEED_THE_KRAKEN_REQUEST"
      | "OFF_WITH_TONGUE_REQUEST";
  }
>;
type CabinSearchRequest = Extract<GameEvent, { type: "CABIN_SEARCH_REQUEST" }>;
/** A request that waits for one other player's answer. */
type TargetedRequest = RemovalRequest | CabinSearchRequest;

/** The Captain's Cabin Search the target is asked to allow. */
function askCabinSearch({
  playerId,
  targetPlayerId,
}: CabinSearchRequest): CaptainCabinSearchStatus {
  return { searcherId: playerId, targetPlayerId, state: "PENDING" };
}

/**
 * Shows the searcher the target's role and original role, makes the target
 * unconvertible, and uses one search.
 */
function completeCabinSearch(
  {
    players,
    assignments = {},
    originalRoles = {},
    cabinSearchCount,
  }: GameContext,
  status: CaptainCabinSearchStatus,
): Partial<GameContext> {
  const target = status.targetPlayerId;
  return {
    captainCabinSearchStatus: {
      ...status,
      state: "COMPLETED",
      result: {
        role: assignments[target],
        originalRole: originalRoles[target],
      },
    },
    cabinSearchCount: cabinSearchCount + 1,
    players: players.map((p) =>
      p.id === target ? { ...p, isUnconvertible: true } : p,
    ),
  };
}

/** The open request the target is asked to answer. */
function askForRemoval({ playerId, targetPlayerId }: RemovalRequest) {
  return {
    initiatorId: playerId,
    targetPlayerId,
    state: "PENDING" as const,
  };
}

/**
 * Shows a card that is one of the two roles the target does not hold (a
 * Cult Leader counts as a Cultist), and makes the target unconvertible.
 */
function executeFlogging(
  players: Player[],
  status: FloggingStatus,
  assignments: Record<string, Role>,
): Partial<GameContext> {
  const targetId = status.targetPlayerId;
  const targetRole = assignments[targetId];
  const isCult = targetRole === "CULT_LEADER" || targetRole === "CULTIST";
  const deck: Role[] = isCult
    ? ["SAILOR", "PIRATE"]
    : targetRole === "SAILOR"
      ? ["PIRATE", "CULTIST"]
      : ["SAILOR", "CULTIST"]; // targetRole === "PIRATE"
  const notRole = deck[Math.floor(Math.random() * deck.length)];
  return {
    isFloggingUsed: true,
    floggingStatus: { ...status, state: "COMPLETED", result: { notRole } },
    players: players.map((p) =>
      p.id === targetId ? { ...p, notRole, isUnconvertible: true } : p,
    ),
  };
}

function executeOffWithTongue(
  players: Player[],
  status: NonNullable<GameContext["offWithTongueStatus"]>,
): Partial<GameContext> {
  return {
    isOffWithTongueUsed: true,
    offWithTongueStatus: { ...status, state: "COMPLETED" },
    players: players.map((p) =>
      p.id === status.targetPlayerId ? { ...p, hasTongue: false } : p,
    ),
  };
}

/** The target refused: the request closes and nothing is used up. */
function cancelFeedTheKraken(
  status: FeedTheKrakenStatus,
): Partial<GameContext> {
  return { feedTheKrakenStatus: { ...status, state: "CANCELLED" } };
}

/**
 * Whether the Cult Leader has been fed to the Kraken. That ends the voyage:
 * "the Cult Leader and all Cultists immediately win the game".
 */
function cultWon({ feedTheKrakenStatus }: GameContext) {
  return feedTheKrakenStatus?.result?.cultVictory === true;
}

/** Eliminates the target. The Cult wins when the target is the Cult Leader. */
function executeFeedTheKraken(
  { players, feedTheKrakenCount }: GameContext,
  status: FeedTheKrakenStatus,
  assignments: Record<string, Role>,
): Partial<GameContext> {
  const targetId = status.targetPlayerId;
  return {
    feedTheKrakenStatus: {
      ...status,
      state: "COMPLETED",
      result: {
        targetPlayerId: targetId,
        cultVictory: assignments[targetId] === "CULT_LEADER",
      },
    },
    players: players.map((p) =>
      p.id === targetId ? { ...p, isEliminated: true } : p,
    ),
    feedTheKrakenCount: feedTheKrakenCount + 1,
  };
}

/** Whoever starts the stash is the first one ready. */
function startGunsStash(initiatorId: string): GunsStashStatus {
  return { state: "WAITING_FOR_PLAYERS", readyPlayers: [initiatorId] };
}

/**
 * Whether every player still in the game is ready. An offline player is
 * waited for: every ready check waits until they come back and tap Ready.
 */
function gunsStashAllReady(status: GunsStashStatus, players: Player[]) {
  return players.every(
    (p) => p.isEliminated || status.readyPlayers.includes(p.id),
  );
}

function confirmGunsStashReady(
  status: GunsStashStatus,
  playerId: string,
): GunsStashStatus {
  const readyPlayers = [...status.readyPlayers];
  if (!readyPlayers.includes(playerId)) {
    readyPlayers.push(playerId);
  }
  return { ...status, readyPlayers };
}

function startGunsDistribution(
  status: GunsStashStatus,
  players: Player[],
): GunsStashStatus {
  // Generate questions for all players
  const playerQuestions: Record<string, number> = {};
  const activePlayers = players.filter((p) => !p.isEliminated);
  activePlayers.forEach((p) => {
    playerQuestions[p.id] = Math.floor(Math.random() * 10);
  });

  // Read the clock once, so every phone's countdown is exactly the quiz length.
  const startTime = Date.now();
  return {
    ...status,
    state: "DISTRIBUTION",
    startTime,
    endTime: startTime + quizDuration(),
    playerQuestions,
  };
}

/**
 * Saves an allocation only from the Cult Leader, in whole counts of zero or
 * more, at most three in total, to seats still in the game. It comes from a
 * phone as it was sent, so it may be missing or no map of counts at all.
 */
function submitGunsDistribution(
  { players }: GameContext,
  assignments: Record<string, Role>,
  status: GunsStashStatus,
  playerId: string,
  distribution: Record<string, number>,
): GunsStashStatus {
  const inGame = (id: string) =>
    players.some((p) => p.id === id && !p.isEliminated);
  if (
    assignments[playerId] !== "CULT_LEADER" ||
    distribution?.constructor !== Object
  )
    return status;
  const counts = Object.entries(distribution);
  const legal =
    counts.every(([id, n]) => inGame(id) && Number.isInteger(n) && n >= 0) &&
    counts.reduce((sum, [, n]) => sum + n, 0) <= 3;
  return legal ? { ...status, distribution } : status;
}

function submitGunsStashAnswer(
  status: GunsStashStatus,
  playerId: string,
  answer: string,
): GunsStashStatus {
  return {
    ...status,
    playerAnswers: { ...status.playerAnswers, [playerId]: answer },
  };
}

/**
 * Scores the quiz and hands out three guns: the Cult Leader's saved ones,
 * and the rest at random to seats still in the game. With no Cult Leader,
 * nobody gets a gun.
 */
function completeGunsStash(
  { players }: GameContext,
  assignments: Record<string, Role>,
  status: GunsStashStatus,
): Partial<GameContext> {
  const led = hasCultLeader(players, assignments);
  const distribution = led ? { ...status.distribution } : {};
  if (led) {
    const inGame = players.filter((p) => !p.isEliminated).map((p) => p.id);
    const given = Object.values(distribution).reduce((a, n) => a + n, 0);
    for (let gun = given; gun < 3; gun++) {
      const id = inGame[Math.floor(Math.random() * inGame.length)];
      distribution[id] = (distribution[id] ?? 0) + 1;
    }
  }
  return {
    isGunsStashUsed: true,
    gunsStashStatus: {
      ...status,
      state: "COMPLETED",
      distribution,
      results: {
        correctAnswers: scoreQuiz(
          status.playerQuestions ?? {},
          status.playerAnswers ?? {},
        ),
      },
    },
  };
}

function cancelGunsStash(
  status: GunsStashStatus,
  playerName: string,
): GunsStashStatus {
  return {
    ...status,
    state: "CANCELLED",
    cancellationReason: `actions.cancelledByPlayer|name:${playerName}`,
  };
}

function startCultCabinSearch(initiatorId: string): CabinSearchStatus {
  return { initiatorId, claims: {}, state: "SETUP" };
}

/** Records the latest claim; a second claim on an officer role cancels. */
function claimCabinSearchRole(
  status: CabinSearchStatus,
  playerId: string,
  role: CabinRole,
): CabinSearchStatus {
  const claims = { ...status.claims, [playerId]: role };
  if (isCabinRoleClaimedByOther(status.claims, playerId, role))
    return {
      ...status,
      claims,
      state: "CANCELLED",
      cancellationReason: "errors.invalidRoleDistribution",
    };
  return { ...status, claims };
}

/**
 * Once every online survivor has claimed, starts the search when each officer
 * role is held, and cancels it otherwise.
 */
function resolveCabinSetup(
  players: Player[],
  status: CabinSearchStatus,
): CabinSearchStatus {
  if (status.state !== "SETUP" || !isCabinSetupComplete(players, status.claims))
    return status;

  const claimed = Object.values(status.claims);
  if (
    !["CAPTAIN", "NAVIGATOR", "LIEUTENANT"].every((role) =>
      claimed.includes(role as CabinRole),
    )
  )
    return {
      ...status,
      state: "CANCELLED",
      cancellationReason: "errors.invalidRoleDistribution",
    };

  // Every survivor has claimed, so every survivor gets a question. A player
  // who is offline may reconnect during the quiz.
  const playerQuestions: Record<string, number> = {};
  players
    .filter((p) => !p.isEliminated)
    .forEach((p) => {
      playerQuestions[p.id] = Math.floor(Math.random() * 10);
    });

  const startTime = Date.now();
  return {
    ...status,
    state: "ACTIVE",
    startTime,
    endTime: startTime + quizDuration(),
    playerQuestions,
    playerAnswers: {},
  };
}

/**
 * A quiz ends when the countdown its phones show ends, plus 100 ms for the
 * answers still in flight. The timer reads the stored end, not the length,
 * so a quiz resumed after a restart keeps its end, and one whose end passed
 * while the server was down ends at once.
 */
type Started = { endTime: number };
function untilQuizEnds(quiz: Started) {
  return Math.max(0, quiz.endTime + 100 - Date.now());
}

/** A player's quiz answer during the search; the last one counts. */
function answerCabinQuiz(
  status: CabinSearchStatus,
  playerId: string,
  answer: string,
): CabinSearchStatus {
  return {
    ...status,
    playerAnswers: { ...status.playerAnswers, [playerId]: answer },
  };
}

/**
 * The search's end: it is used up, and its result lists who answered their
 * own question right.
 */
function finishCabinSearch(status: CabinSearchStatus): Partial<GameContext> {
  return {
    isCultCabinSearchUsed: true,
    cabinSearchStatus: {
      ...status,
      state: "COMPLETED",
      result: {
        correctAnswers: scoreQuiz(
          status.playerQuestions || {},
          status.playerAnswers || {},
        ),
      },
    },
  };
}

function cancelCabinSearch(
  status: CabinSearchStatus,
  name: string,
): CabinSearchStatus {
  return {
    ...status,
    state: "CANCELLED",
    cancellationReason: `actions.cancelledByPlayer|name:${name}`,
  };
}

export const gameMachine = setup({
  types: {
    context: {} as GameContext,
    events: {} as GameEvent,
  },
  delays: {
    // Every quiz sets its end time as it starts.
    conversionQuiz: ({ context }) =>
      untilQuizEnds((context.conversionStatus as { round: Started }).round),
    cabinQuiz: ({ context }) =>
      untilQuizEnds(context.cabinSearchStatus as Started),
    gunsQuiz: ({ context }) =>
      untilQuizEnds(context.gunsStashStatus as Started),
  },
  guards: {
    // The server sets playerId on every client event to the sending seat.
    isHost: ({ context, event }) =>
      isHostId(context, (event as { playerId?: string }).playerId),
    hasMinPlayers: ({ context }) => context.players.length >= MIN_PLAYERS,
    hasDealtRoles: ({ context }) => context.originalRoles !== undefined,
    isExistingPlayer: ({ context, event }) =>
      event.type === "JOIN_LOBBY" &&
      context.players.some((player) => player.id === event.playerId),
    canSetRoleCounts: ({ context, event }) =>
      canSetRoleCounts(context, event as SetRoleCountsEvent),
    canSetMode: ({ context, event }) =>
      canSetMode(context, event as SetRoleDistributionModeEvent),
    isManualMode: ({ context }) => context.roleDistributionMode === "manual",
    isAutomaticMode: ({ context }) =>
      context.roleDistributionMode === "automatic",
    allRolesConfirmed: ({ context }) =>
      context.roleSelectionStatus !== undefined &&
      picksDealt(
        context.roleSelectionStatus,
        context.players,
        context.roleCounts,
      ),
    // Checked only while a ritual waits, so it always has its status.
    conversionCancelled: ({ context }) =>
      (context.conversionStatus as ConversionStatus).state === "CANCELLED",
    conversionActive: ({ context }) =>
      (context.conversionStatus as ConversionStatus).state === "ACTIVE",
    cabinSearchActive: ({ context }) =>
      context.cabinSearchStatus?.state === "ACTIVE",
    cabinSearchComplete: ({ context }) =>
      context.cabinSearchStatus?.state === "COMPLETED",
    cabinSearchCancelled: ({ context }) =>
      context.cabinSearchStatus?.state === "CANCELLED",
    gunsStashAllReady: ({ context }) =>
      context.gunsStashStatus !== undefined &&
      gunsStashAllReady(context.gunsStashStatus, context.players),
    gunsStashDistribution: ({ context }) =>
      context.gunsStashStatus?.state === "DISTRIBUTION",
    gunsStashComplete: ({ context }) =>
      context.gunsStashStatus?.state === "COMPLETED",
    gunsStashNotUsed: ({ context }) => context.isGunsStashUsed !== true,
    cabinSearchNotUsed: ({ context }) => context.isCultCabinSearchUsed !== true,
    floggingNotUsed: ({ context }) => context.isFloggingUsed !== true,
    cultWon: ({ context }) => cultWon(context),
    // Start events name their sender in initiatorId.
    // The sender still holds a seat at the table.
    atTable: ({ context, event }) =>
      context.players.some(
        (p) => p.id === (event as { playerId?: string }).playerId,
      ),
    isInGame: ({ context, event }) =>
      isInGame(
        context,
        "initiatorId" in event
          ? event.initiatorId
          : (event as { playerId?: string }).playerId,
      ),
    // Only requests that wait for another player's answer carry this guard.
    canAsk: ({ context, event }) => canAsk(context, event as TargetedRequest),
    conversionNotAtLimit: ({ context }) => (context.conversionCount || 0) < 3,
    feedTheKrakenNotAtLimit: ({ context }) =>
      (context.feedTheKrakenCount || 0) < 2,
    cabinSearchNotAtLimit: ({ context }) => (context.cabinSearchCount || 0) < 2,
    offWithTongueNotUsed: ({ context }) => context.isOffWithTongueUsed !== true,
    lastPlayerLeaving: ({ context, event }) => {
      if (!("playerId" in event)) return false;
      const remaining = context.players.filter((p) => p.id !== event.playerId);
      return remaining.length === 0;
    },
    isPromptedPlayer: ({ context, event }) => isPromptedPlayer(context, event),
    // The sender asked for the waiting request that `response` answers.
    isAsker: (
      { context, event },
      { response }: { response: GameEvent["type"] },
    ) => isAsker(context, event, response),
    isConfirmed: ({ event }) =>
      (event as { confirmed?: unknown }).confirmed === true,
    canStartManual: ({ context, event }) => canStart(context, event, "manual"),
    canStartAutomatic: ({ context, event }) =>
      canStart(context, event, "automatic"),
    canKickPlayer: ({ context, event }) =>
      canKickPlayer(context, event as KickPlayerEvent),
  },
  actions: {
    // Lobby actions - defined inline for type safety
    addHostPlayer: assign(({ context, event }) => {
      if (event.type !== "CREATE_LOBBY") return {};
      const players = [
        ...context.players,
        createPlayer(event.playerId, event.playerName, event.playerPhoto, true),
      ];
      return {
        code: event.code,
        players,
        roleCounts:
          context.players.length === 0
            ? getDefaultRoleCountsForPlayerCount(players.length)
            : getRoleCountsForNextPlayerCount(context, players.length),
        roleCountsCustomized:
          context.players.length === 0 ? false : context.roleCountsCustomized,
      };
    }),

    addPlayer: assign(({ context, event }) => {
      if (event.type !== "JOIN_LOBBY") return {};
      if (context.players.some((p) => p.id === event.playerId))
        // A rejoin keeps the seat's profile; UPDATE_PROFILE changes it.
        return { players: setOnline(context.players, event.playerId, true) };
      return seat(context, [
        ...context.players,
        createPlayer(
          event.playerId,
          event.playerName,
          event.playerPhoto,
          false,
        ),
      ]);
    }),

    removePlayer: assign(({ context, event }) =>
      event.type === "LEAVE_LOBBY" ? unseat(context, event.playerId) : {},
    ),

    kickPlayer: assign(({ context, event }) =>
      event.type === "KICK_PLAYER"
        ? seat(
            context,
            context.players.filter((p) => p.id !== event.targetPlayerId),
          )
        : {},
    ),

    updateProfile: assign(({ context, event }) =>
      event.type === "UPDATE_PROFILE" ? setProfile(context, event) : {},
    ),

    addBot: assign(({ context }) => seatBot(context)),

    setRoleDistributionMode: assign(({ event }) => {
      if (event.type !== "SET_ROLE_DISTRIBUTION_MODE") return {};
      return { roleDistributionMode: event.mode };
    }),

    setRoleCounts: assign(({ event }) => {
      if (event.type !== "SET_ROLE_COUNTS") return {};
      return {
        roleCounts: { ...event.counts },
        roleCountsCustomized: true,
      };
    }),

    resetRoleCounts: assign(({ context }) => tableRoleCounts(context)),

    // Role assignment actions
    assignRolesAutomatic: assign(({ context }) => dealRoles(context)),

    initManualRoleSelection: assign(({ context }) => ({
      roleSelectionStatus: openRoleSelection(context.roleCounts),
    })),

    selectRole: assign(({ context, event }) =>
      event.type === "SELECT_ROLE" && context.roleSelectionStatus
        ? {
            roleSelectionStatus: pickRole(
              context.roleSelectionStatus,
              event.playerId,
              event.role,
            ),
          }
        : {},
    ),

    confirmRole: assign(({ context, event }) => {
      if (event.type !== "CONFIRM_ROLE" || !context.roleSelectionStatus)
        return {};
      return {
        roleSelectionStatus: confirmPick(
          context.roleSelectionStatus,
          context.players,
          context.roleCounts,
          event.playerId,
        ),
      };
    }),

    finalizeManualRoles: assign(({ context }) => dealSelectedRoles(context)),

    cancelRoleSelection: assign(({ context, event }) =>
      event.type === "CANCEL_ROLE_SELECTION" && context.roleSelectionStatus
        ? {
            roleSelectionStatus: cancelPicks(
              context.roleSelectionStatus,
              context.players,
              event.playerId,
            ),
          }
        : {},
    ),

    // Conversion actions
    startConversion: assign(({ event }) =>
      event.type === "START_CONVERSION"
        ? { conversionStatus: startRitual(event.initiatorId) }
        : {},
    ),

    respondConversion: assign(({ context, event }) =>
      event.type === "RESPOND_CONVERSION" && context.conversionStatus
        ? {
            conversionStatus: answerRitual(
              context.players,
              context.conversionStatus,
              event.playerId,
              event.accept,
            ),
          }
        : {},
    ),

    submitConversionAction: assign(({ context, event }) => {
      const status = context.conversionStatus;
      const round = status?.round;
      if (
        event.type !== "SUBMIT_CONVERSION_ACTION" ||
        !status ||
        !round ||
        !context.assignments
      )
        return {};
      if (event.action === "PICK_PLAYER" && event.targetId)
        return {
          conversionStatus: {
            ...status,
            round: pickConversionTarget(
              context,
              context.assignments,
              round,
              event.playerId,
              event.targetId,
            ),
          },
        };
      if (event.action === "ANSWER_QUIZ" && event.answer)
        return {
          conversionStatus: {
            ...status,
            round: answerQuiz(round, event.playerId, event.answer),
          },
        };
      return {};
    }),

    completeConversion: assign(({ context }) => {
      const status = context.conversionStatus;
      const round = status?.round;
      if (!status || !round || !context.assignments) return {};
      return completeConversion(
        context,
        context.assignments,
        status,
        round,
        scoreQuiz(round.playerQuestions, round.playerAnswers),
      );
    }),

    clearConversionStatus: assign({ conversionStatus: undefined }),

    // Captain's Cabin Search actions (role reveal)
    startCaptainCabinSearch: assign(({ event }) => ({
      captainCabinSearchStatus: askCabinSearch(event as CabinSearchRequest),
    })),

    completeCaptainCabinSearch: assign(({ context }) =>
      context.captainCabinSearchStatus
        ? completeCabinSearch(context, context.captainCabinSearchStatus)
        : {},
    ),

    clearCaptainCabinSearchStatus: assign({
      captainCabinSearchStatus: undefined,
    }),

    // Cult cabin search actions
    startCultCabinSearch: assign(({ event }) =>
      event.type === "START_CULT_CABIN_SEARCH"
        ? { cabinSearchStatus: startCultCabinSearch(event.initiatorId) }
        : {},
    ),

    claimCabinSearchRole: assign(({ context, event }) =>
      event.type === "CLAIM_CULT_CABIN_SEARCH_ROLE" && context.cabinSearchStatus
        ? {
            cabinSearchStatus: claimCabinSearchRole(
              context.cabinSearchStatus,
              event.playerId,
              event.role,
            ),
          }
        : {},
    ),

    resolveCabinSetup: assign(({ context }) =>
      context.cabinSearchStatus
        ? {
            cabinSearchStatus: resolveCabinSetup(
              context.players,
              context.cabinSearchStatus,
            ),
          }
        : {},
    ),

    submitCabinSearchAnswer: assign(({ context, event }) =>
      event.type === "SUBMIT_CULT_CABIN_SEARCH_ACTION" &&
      context.cabinSearchStatus
        ? {
            cabinSearchStatus: answerCabinQuiz(
              context.cabinSearchStatus,
              event.playerId,
              event.answer,
            ),
          }
        : {},
    ),

    completeCabinSearch: assign(({ context }) =>
      context.cabinSearchStatus
        ? finishCabinSearch(context.cabinSearchStatus)
        : {},
    ),

    cancelCabinSearch: assign(({ context, event }) => {
      if (
        event.type !== "CANCEL_CULT_CABIN_SEARCH" ||
        !context.cabinSearchStatus
      )
        return {};
      const name =
        context.players.find((p) => p.id === event.playerId)?.name ??
        event.playerId;
      return {
        cabinSearchStatus: cancelCabinSearch(context.cabinSearchStatus, name),
      };
    }),

    clearCabinSearchStatus: assign({ cabinSearchStatus: undefined }),

    // Guns stash actions
    startGunsStash: assign(({ event }) =>
      event.type === "START_CULT_GUNS_STASH"
        ? { gunsStashStatus: startGunsStash(event.initiatorId) }
        : {},
    ),

    confirmGunsStashReady: assign(({ context, event }) =>
      event.type === "CONFIRM_CULT_GUNS_STASH_READY" && context.gunsStashStatus
        ? {
            gunsStashStatus: confirmGunsStashReady(
              context.gunsStashStatus,
              event.playerId,
            ),
          }
        : {},
    ),

    // Called automatically when all cult members are ready
    startGunsDistribution: assign(({ context }) =>
      context.gunsStashStatus
        ? {
            gunsStashStatus: startGunsDistribution(
              context.gunsStashStatus,
              context.players,
            ),
          }
        : {},
    ),

    submitGunsDistribution: assign(({ context, event }) =>
      event.type === "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION" &&
      context.gunsStashStatus &&
      context.assignments
        ? {
            gunsStashStatus: submitGunsDistribution(
              context,
              context.assignments,
              context.gunsStashStatus,
              event.playerId,
              event.distribution,
            ),
          }
        : {},
    ),

    submitGunsStashAnswer: assign(({ context, event }) =>
      event.type === "SUBMIT_CULT_GUNS_STASH_ACTION" && context.gunsStashStatus
        ? {
            gunsStashStatus: submitGunsStashAnswer(
              context.gunsStashStatus,
              event.playerId,
              event.answer,
            ),
          }
        : {},
    ),

    completeGunsStash: assign(({ context }) =>
      context.gunsStashStatus && context.assignments
        ? completeGunsStash(
            context,
            context.assignments,
            context.gunsStashStatus,
          )
        : {},
    ),

    cancelGunsStash: assign(({ context, event }) =>
      event.type === "CANCEL_CULT_GUNS_STASH" && context.gunsStashStatus
        ? {
            gunsStashStatus: cancelGunsStash(
              context.gunsStashStatus,
              context.players.find((p) => p.id === event.playerId)?.name ??
                event.playerId,
            ),
          }
        : {},
    ),

    clearGunsStashStatus: assign({ gunsStashStatus: undefined }),

    // Flogging actions
    startFlogging: assign(({ event }) => ({
      floggingStatus: askForRemoval(event as RemovalRequest),
    })),

    executeFlogging: assign(({ context }) =>
      context.floggingStatus && context.assignments
        ? executeFlogging(
            context.players,
            context.floggingStatus,
            context.assignments,
          )
        : {},
    ),

    clearFloggingStatus: assign({ floggingStatus: undefined }),

    // Off with the Tongue actions
    startOffWithTongue: assign(({ event }) => ({
      offWithTongueStatus: askForRemoval(event as RemovalRequest),
    })),

    executeOffWithTongue: assign(({ context }) =>
      context.offWithTongueStatus
        ? executeOffWithTongue(context.players, context.offWithTongueStatus)
        : {},
    ),

    // Feed The Kraken actions
    startFeedTheKraken: assign(({ event }) => ({
      feedTheKrakenStatus: askForRemoval(event as RemovalRequest),
    })),

    cancelFeedTheKraken: assign(({ context }) =>
      context.feedTheKrakenStatus
        ? cancelFeedTheKraken(context.feedTheKrakenStatus)
        : {},
    ),

    executeFeedTheKraken: assign(({ context }) =>
      context.feedTheKrakenStatus && context.assignments
        ? executeFeedTheKraken(
            context,
            context.feedTheKrakenStatus,
            context.assignments,
          )
        : {},
    ),

    clearFeedTheKrakenStatus: assign({
      feedTheKrakenStatus: undefined,
    }),

    clearOffWithTongueStatus: assign({ offWithTongueStatus: undefined }),
    resetGame: assign(({ context }) => resetVoyage(context)),

    backToLobby: assign(({ context }) => endVoyage(context)),
    walkOut: assign(({ context, event }) =>
      event.type === "LEAVE_LOBBY" ? walkOut(context, event.playerId) : {},
    ),

    // Connection handling
    playerDisconnected: assign(({ context, event }) =>
      event.type === "PLAYER_DISCONNECTED"
        ? { players: setOnline(context.players, event.playerId, false) }
        : {},
    ),

    eliminatePlayer: assign(({ context, event }) => {
      if (event.type !== "DENIAL_OF_COMMAND") return {};
      return {
        players: context.players.map((p) =>
          p.id === event.playerId ? { ...p, isEliminated: true } : p,
        ),
      };
    }),
  },
}).createMachine({
  /** @xstate-layout N4IgpgJg5mDOIC5RQIYFswDoA2B7ARvgJ6ZhoAOALkQMQDCASgKICCAKkwPoAyA8gEL8AmgG0ADAF1EocrlgBLSvNwA7aSAAeiAEwBOXQA5MAFgCsAZm0A2c2OPmLVgDQgiiKwHZzmG6e3-jKwMrbQ8PAF9wl1QMHAJiTAB3FEV5FSgaACleAEkAOR4BYXEpJBBZBSVVdS0EbWMDXUwLAEZzewNgtpsXNwRdbSMQho87FrEvCKiQGKw8QhJk1PSablYANS4+QVFJdQrU6rLawZarH1MbMTsxA39dXsRg02bjFsC2j10HTsjo9Dm8UWKSUKzWLE2hR2IhapRkckOamOOgaxkwBlMujMjXauisplMjwQBksPg8LQ8pjEugJ5nJxj+MwBcQWSRBaQyAGkcnROZwAArcFhCJgMEr7BFVJGgE4GM4XK43O56IkeKxNUyddotAbmfSWRmzFkJJagrk8vmC4WimFw8qS5TSzQozGYcZYlqXakDKzOVyILzncnBcye67XTWG5nzE3slYAVX5ABF2Fx+QxeAAxHJrcVlA5Smo6PxNDGegbGcmmYzfIlWYxiTBqgktbR2QIN7RR2Ix4HLDIsJNJzj8XhsPPwyqOot1KmNvHjYzGNvBLzaInVtFy7R67SagYeQLdwGs00cmgAZSYbE4GbWnCTOQvbAYOX48bYOV4BQAsrwk0wE72lORwyiiXiYIYS6anKQS3ESS5GBiB6huYerUsexp9mal5sCwDA3gA4iwP6AXs+YOqBzoIH4RJyiY+g0l4JK6GIVitphvZsv2uH4URJGAbCEogU6tS0f6dR6C0Ph0i0OrVkElYGJxQLcThVoigwD5PnQ355EwdAcEmQEFtOyKzmI0kEqinr1ronxEg42iQWxnrmJ4GL2PYKmnnGGQaaKt4GXpBlGSZlGicWdgmAYS6hpiAw7kSe7nDStjtP4oZhLFmHkNgKBEBymAAE64NgYAXmA5UAMZSpeTBrIZt68Lm5GToiM7Vo2fjtKMlj1A2DwSeYjQmDWvqdONOq5flhXpCVZUVVVYC1Y69DftmDA-s1rV2qZVFiWhzS2cujSXLFBjJd8DH4jWerLhYDLTEaeUFUVpXlZVNV1XQLB5HQDU7VwV6NZ+37hSJM7aO8qWtJYrGeqEyWulYYgJXSnhtvWM1vfNH1Ld9a0Qx15nWNJQSUmxsXsTq5gIZS6Knd8e5ueqONzVAmDyBA5W8QRnC6XkmwMBeX55MThbmboHjJWIDgmGhdy3O8ctHs9zKvRzXM82A9AsPw+ScFe+F0AAEkFACK8ZMM+EtmWBCCejqTb4gSeiUuxBJEm0nRuux1xnJZliRursSa0V3O85mfCEYR+SEZb1u221wEkw77xUpBdLYmjBgeG2dMSZiaKGI0y4F58Xah1g4fzZHuvPnxAvxtwN6-QbBTGwwZt2wdiCBB4mCnG5LSdASJLe6YEE6niWr2O8e7sxHOt823LdEfGeQXkbeEXqbveRQgA9D3KI9j5qhd9Dq9TNDBBjUvndxTP8YezcvUdMEww5sKbXCcgwLBORMAKMwK2Ntxwp32ofPcg86RznJJSPUrZVSaiHniakFg7D2QJEvOuK8syZk4AAdRyD-TgbBvyEWtoncBB8ZxOyaM2N20tLiekJBJcYEELpmDlr6SkLRcGc3rjQfgLBeTkN4FCYokCIpQxhpBOGehLJ+Blhw64zkA56hGnLH45hBHa15swK8-FSJ0PMu8DwRhLj1FCGxBo9ZvZSQUcGUw7w86tiei-Gub88G8wClpR8F5Bb6UMl-Mx6d7AvHdCNU+dIkocJ1Oca4DZ8TqjQoEZS1dMC1yESvfxQVgmhTCTIyG5iOiYDlqxTBA97Le3GI2NG1JAg7i+HKTxTJX6405tVVQAA3MAxUFCqGyWAFQEBzxGP5N+Ycgthai3BiUtO1E2jrjUaxW+DZPTBErKPKuXjsk+O6X0gZQyVAjLGeecJ1FEqYHQjYVs9YH6qKvqhW5DYGijwjFiZ+HTvFdMwD0lQ-TBmOnOeMlYtphJLNqO5Qe3xKY6k9OSJidTgiMzRhSXcYQvj6MBcC05mAUCrX6ZeeM-AfykIFt+OZYtOBiLBuLRZksHYJWaJY7oeI0IWHYVfak0kRr530NYayId9k5IBSgfAaRKooGKtVAAFiwVaqg9YdyNqwbu5tJnfivFc2oDCXYEhLB7NhjiBhDwmJ0aGZh0F7N+Qc-51VJXSrALKhVSqfr60Nl3M2QULxTK3oJPasjzGuMYa7Y1rCvYJPVOiZR6plRyV9PogAZngKAUAOQerWtHXgsd45UryJtH87BaXasDXqxA7wGxZ0PJqXO+c5YIX0BUhwmMaRiD3A0VN6bM3pGzSq3N+a8gJ0FsW0t34-UBt1UJCipSIm2FrTnTUjbL79zlhUu4tIawNEaHal6hyAUAFdsCUDoM6lQMq5XyvoEKHI206DrwFl6zuGrfV3jIsG+d1FMSNgpLTdiWJrjkm9iMCphhbj2BpNYqwuKT1novVehVpLyWUsfa3Z9aqfXm3pWLStNE1QmD0OqAYU887Um9kgt0S48Q7sstLPRWTxXVXg+eqVl7XXXr1v9QG6G24vvVSbfeTL7bXP8Lc1i9zrCDTCJR107Q7BeC9GlTJYrD0sdPWxl1bqb34ciT4Jp9Ydx2EsGux2HymwDwxJNL4h59FQCPSoWAF5KAoFgDesdOQtrNww1QreO8WB7yCoOXYX7oXuA3TYlp9ZlwNDM6PEaJgp5UgpNDPw-h7OOec659zKGKVr185vbejcguBJfG+D8eGRN9xoncN0TTLETFpDSb2h5nJUg6P4X0tkfkHv+Q5pzLm3M3ovGS-LPmN7+ZKzhwyVWwvMuoqjJJSCJiWspPEq+9ZzgtmsKcCY9lMuDZyx5v6ANuATc4H54ru9hPzdE7UY+w9Wjnwnhw8kjYSOuJsN8VsbRDvZeGzQPTngT5yWexiC+3sSTeHGJcSx9ksRxdTWASAbB5VgE5MVFAABrUZNBMyf2-r-Tg-9AHAKnTqz9UKFsnBB3A4DFILD2VWX0TyQ8azWrVJ20+yPUfo8xzjvHBOv7kOJ6ToBICbbTqDdT+7iAbl3NDNJp5RIO0Wp3BlE6nh9G4BTSmohih5VsFUA5sAA6VA0AIcQ0h5sKEjuoeW3V1XD5uPnNnetK6C6q7COiNKth7I+1cTrvXBvKBG5N0es3yqLdW5IWQu3VCuCO5l3O8L5nRhLo93nL3ElOjSSxP4OSZhUbyUwimtI8h3OQBEWIvkFCpGhdlzV61sNUJKMRs8nQbi-Zo0xHKey+JIjTBULgCAcB1CzCb4fAAtMgiS0+knhiX8v6GPliBT6hm8aS7o3jKZ9H6TbTQzC2DVCxUIqW18kDIFQPo7UaeICyoPOWHKGi3DxDygMNJbluPzv+w8at9kuIzx0gN9SZLgmhhVLhUZ74QxO9HZO0NQwhDBDButO1YMmNDlQCHZ3JZYXh9B8R-0wdOhvh9F8YvoVoFsoEZwW1MRs4846Rgg2ID9+51lOxLESQsFqZ9F64sDlk20FZDxfQbAQgFJKNzV7I5Y7BUYGxLFcVjkQUqIqDzJYpvZrhvA0Z0JggSQ9Bqw5CgUTlQVyBRlwUoBeD9VrpLA5Y9w1D1RNQ6l7JmgJg2gLA2xbgRo9D8VQUiUlB+kzD3AsQTA2IUpHA858R7DnIFM3hs8+V3hcVENON3Vo8-DHYA9IIggSN2IRpRCOEsos4lxWwtFyQKQe1cAM0s0kjU978UiKRAiQhLIwhoZocNwb41R-BGs8Q1RKw4NNN4idNkiKQ0RxhA45J3Qgho0r4YIKlXEC4MRqRBh90NZD0BsAd3NkjoZpJj8qZOhPArhLoOFvgj9xgQg5JT885VN7VxUU0UcIA0cMcsdccnQlCHY85VcQhb4Roax852hLB2k+stZdd9dDdjd0hI9zd+jWJnJUZ4VPh7BdxVCN1jiuhyxuh0D9ly8VBK90cIBkjxI+hoZyRblgggNrADiaQh9wggA */
  id: "game",
  initial: "lobby",
  context: initialContext,

  states: {
    lobby: {
      initial: "empty",
      states: {
        empty: {
          on: {
            CREATE_LOBBY: {
              target: "waiting",
              actions: "addHostPlayer",
            },
          },
        },

        waiting: {
          on: {
            // A lobby has no size limit.
            JOIN_LOBBY: { actions: "addPlayer" },
            LEAVE_LOBBY: [
              {
                guard: "lastPlayerLeaving",
                target: "empty",
                actions: ["removePlayer", "backToLobby"],
              },
              {
                actions: "removePlayer",
              },
            ],
            // The host is never kicked, so a kick never empties the room.
            KICK_PLAYER: {
              guard: "canKickPlayer",
              actions: "kickPlayer",
            },
            UPDATE_PROFILE: {
              actions: "updateProfile",
            },
            ADD_BOT: {
              guard: "isHost",
              actions: "addBot",
            },
            SET_ROLE_DISTRIBUTION_MODE: {
              guard: "canSetMode",
              actions: "setRoleDistributionMode",
            },
            SET_ROLE_COUNTS: {
              guard: "canSetRoleCounts",
              actions: "setRoleCounts",
            },
            RESET_ROLE_COUNTS: {
              guard: "isHost",
              actions: "resetRoleCounts",
            },
            START_GAME: [
              {
                guard: "canStartManual",
                target: "#game.playing.roleSelection",
                actions: "initManualRoleSelection",
              },
              {
                guard: "canStartAutomatic",
                target: "#game.playing.idle",
                actions: "assignRolesAutomatic",
              },
            ],
            PLAYER_DISCONNECTED: {
              actions: "playerDisconnected",
            },
          },
        },
      },
    },

    playing: {
      on: {
        PLAYER_DISCONNECTED: {
          actions: "playerDisconnected",
        },
        JOIN_LOBBY: {
          guard: "isExistingPlayer",
          actions: "addPlayer",
        },
        // A leave always counts: a voyage admits only its own players, so
        // once the last one leaves the room must open again, and nothing
        // may keep waiting on a player who has gone.
        LEAVE_LOBBY: [
          {
            guard: "lastPlayerLeaving",
            target: "#game.lobby.empty",
            actions: ["removePlayer", "backToLobby"],
          },
          { guard: "atTable", target: ".idle", actions: "walkOut" },
        ],
        // An unfinished manual deal has no initial game state to restore.
        RESET_GAME: {
          guard: and(["isHost", "hasDealtRoles"]),
          target: ".idle",
          actions: "resetGame",
        },
      },
      initial: "idle",
      states: {
        roleSelection: {
          on: {
            // A phone keeps its seat until its socket closes, so a player
            // who was kicked or left can still send these.
            SELECT_ROLE: {
              guard: "isInGame",
              actions: "selectRole",
            },
            CONFIRM_ROLE: {
              guard: "isInGame",
              actions: "confirmRole",
            },
            CANCEL_ROLE_SELECTION: {
              guard: "isInGame",
              target: "#game.lobby.waiting",
              actions: "cancelRoleSelection",
            },
            LEAVE_LOBBY: [
              {
                guard: "lastPlayerLeaving",
                target: "#game.lobby.empty",
                actions: ["removePlayer", "backToLobby"],
              },
              {
                guard: "atTable",
                target: "#game.lobby.waiting",
                actions: "walkOut",
              },
            ],
          },
          always: [
            {
              guard: "allRolesConfirmed",
              target: "idle",
              actions: "finalizeManualRoles",
            },
          ],
        },

        idle: {
          always: { guard: "cultWon", target: "over" },
          on: {
            START_CONVERSION: {
              // A ritual starts even with no one to convert, so no screen
              // reveals that the cult has run out of targets.
              guard: and(["conversionNotAtLimit", "isInGame"]),
              target: "conversion",
              actions: "startConversion",
            },
            CABIN_SEARCH_REQUEST: {
              guard: and(["cabinSearchNotAtLimit", "canAsk"]),
              target: "cabinSearchAction",
              actions: "startCaptainCabinSearch",
            },
            FLOGGING_REQUEST: {
              guard: and(["floggingNotUsed", "canAsk"]),
              target: "floggingAction",
              actions: "startFlogging",
            },
            // Marking a player out again, or one not at the table, changes nothing.
            DENIAL_OF_COMMAND: { actions: "eliminatePlayer" },
            START_CULT_CABIN_SEARCH: {
              guard: and(["cabinSearchNotUsed", "isInGame"]),
              target: "cultCabinSearch",
              actions: "startCultCabinSearch",
            },
            START_CULT_GUNS_STASH: {
              guard: and(["gunsStashNotUsed", "isInGame"]),
              target: "gunsStash",
              actions: "startGunsStash",
            },
            FEED_THE_KRAKEN_REQUEST: {
              guard: and(["feedTheKrakenNotAtLimit", "canAsk"]),
              target: "feedTheKraken",
              actions: "startFeedTheKraken",
            },
            OFF_WITH_TONGUE_REQUEST: {
              guard: and(["offWithTongueNotUsed", "canAsk"]),
              target: "offWithTongueAction",
              actions: "startOffWithTongue",
            },
            BACK_TO_LOBBY: {
              guard: "isHost",
              target: "#game.lobby.waiting",
              actions: "backToLobby",
            },
          },
        },

        conversion: {
          initial: "pending",
          states: {
            pending: {
              on: {
                RESPOND_CONVERSION: {
                  guard: "isInGame",
                  actions: "respondConversion",
                },
              },
              always: [
                {
                  guard: "conversionCancelled",
                  target: "#game.playing.idle",
                  // Don't clear - let UI show the cancellation message
                },
                {
                  guard: "conversionActive",
                  target: "active",
                },
              ],
            },
            active: {
              on: {
                SUBMIT_CONVERSION_ACTION: {
                  guard: "isInGame",
                  actions: "submitConversionAction",
                },
                RESUME_QUIZ: { target: "active", reenter: true },
              },
              after: {
                conversionQuiz: {
                  target: "#game.playing.idle",
                  actions: "completeConversion",
                },
              },
            },
          },
        },

        cabinSearchAction: {
          on: {
            CABIN_SEARCH_RESPONSE: [
              {
                guard: and(["isPromptedPlayer", "isConfirmed"]),
                target: "idle",
                actions: ["completeCaptainCabinSearch"],
              },
              {
                guard: "isPromptedPlayer",
                target: "idle",
                actions: "clearCaptainCabinSearchStatus",
              },
            ],
            // A no, or the searcher or the host calling it off, uses
            // nothing up.
            CANCEL_REMOVAL_REQUEST: {
              guard: or([
                {
                  type: "isAsker",
                  params: { response: "CABIN_SEARCH_RESPONSE" as const },
                },
                "isHost",
              ]),
              target: "idle",
              actions: "clearCaptainCabinSearchStatus",
            },
          },
        },

        floggingAction: {
          on: {
            CANCEL_REMOVAL_REQUEST: {
              guard: or([
                {
                  type: "isAsker",
                  params: {
                    response: "FLOGGING_CONFIRMATION_RESPONSE" as const,
                  },
                },
                "isHost",
              ]),
              target: "idle",
              actions: "clearFloggingStatus",
            },
            FLOGGING_CONFIRMATION_RESPONSE: [
              {
                guard: and(["isPromptedPlayer", "isConfirmed"]),
                target: "idle",
                actions: ["executeFlogging"],
              },
              {
                guard: "isPromptedPlayer",
                target: "idle",
                actions: "clearFloggingStatus",
              },
            ],
          },
        },

        cultCabinSearch: {
          initial: "setup",
          // Note: We intentionally do NOT clear cabinSearchStatus on COMPLETED
          // The client needs to display the results before the user navigates away
          states: {
            // Any player still in the game can cancel while roles are
            // claimed; once the search has begun, nobody can.
            setup: {
              on: {
                CANCEL_CULT_CABIN_SEARCH: {
                  guard: "isInGame",
                  target: "#game.playing.idle",
                  actions: "cancelCabinSearch",
                },
                CLAIM_CULT_CABIN_SEARCH_ROLE: {
                  guard: "isInGame",
                  actions: ["claimCabinSearchRole", "resolveCabinSetup"],
                },
              },
              always: [
                {
                  // Transition to active when state becomes ACTIVE
                  guard: "cabinSearchActive",
                  target: "active",
                },
                {
                  guard: "cabinSearchCancelled",
                  target: "#game.playing.idle",
                },
              ],
            },
            active: {
              on: {
                SUBMIT_CULT_CABIN_SEARCH_ACTION: {
                  guard: "isInGame",
                  actions: "submitCabinSearchAnswer",
                },
                RESUME_QUIZ: { target: "active", reenter: true },
              },
              after: {
                cabinQuiz: {
                  actions: "completeCabinSearch",
                  target: "#game.playing.idle",
                },
              },
            },
          },
        },

        gunsStash: {
          initial: "waiting",
          states: {
            // Any player still in the game can cancel during the Ready
            // check; once the guns are being handed out, nobody can.
            waiting: {
              on: {
                CANCEL_CULT_GUNS_STASH: {
                  guard: "isInGame",
                  target: "#game.playing.idle",
                  actions: "cancelGunsStash",
                },
                CONFIRM_CULT_GUNS_STASH_READY: {
                  guard: "isInGame",
                  actions: "confirmGunsStashReady",
                },
              },
              always: [
                {
                  // When all cult members are ready, transition to distribution
                  guard: "gunsStashAllReady",
                  target: "distribution",
                  actions: "startGunsDistribution",
                },
              ],
            },
            distribution: {
              on: {
                SUBMIT_CULT_GUNS_STASH_DISTRIBUTION: {
                  guard: "isInGame",
                  actions: "submitGunsDistribution",
                },
                SUBMIT_CULT_GUNS_STASH_ACTION: {
                  guard: "isInGame",
                  actions: "submitGunsStashAnswer",
                },
                RESUME_QUIZ: { target: "distribution", reenter: true },
              },
              after: {
                gunsQuiz: {
                  actions: "completeGunsStash",
                  target: "#game.playing.idle",
                },
              },
            },
          },
        },

        feedTheKraken: {
          on: {
            CANCEL_REMOVAL_REQUEST: {
              guard: or([
                {
                  type: "isAsker",
                  params: { response: "FEED_THE_KRAKEN_RESPONSE" as const },
                },
                "isHost",
              ]),
              target: "idle",
              actions: "cancelFeedTheKraken",
            },
            FEED_THE_KRAKEN_RESPONSE: [
              {
                guard: and(["isPromptedPlayer", "isConfirmed"]),
                target: "idle",
                actions: ["executeFeedTheKraken"],
              },
              {
                guard: "isPromptedPlayer",
                target: "idle",
                actions: "cancelFeedTheKraken",
              },
            ],
          },
        },

        // The Cult won: nothing in the game moves until Back to Lobby.
        over: {
          on: {
            BACK_TO_LOBBY: {
              guard: "isHost",
              target: "#game.lobby.waiting",
              actions: "backToLobby",
            },
            // A voyage admits only its own players, so once the last one
            // leaves, the room must open again for a new lobby.
            LEAVE_LOBBY: [
              {
                guard: "lastPlayerLeaving",
                target: "#game.lobby.empty",
                actions: ["removePlayer", "backToLobby"],
              },
              { actions: "removePlayer" },
            ],
          },
        },

        offWithTongueAction: {
          on: {
            CANCEL_REMOVAL_REQUEST: {
              guard: or([
                {
                  type: "isAsker",
                  params: { response: "OFF_WITH_TONGUE_RESPONSE" as const },
                },
                "isHost",
              ]),
              target: "idle",
              actions: "clearOffWithTongueStatus",
            },
            OFF_WITH_TONGUE_RESPONSE: [
              {
                guard: and(["isPromptedPlayer", "isConfirmed"]),
                target: "idle",
                actions: ["executeOffWithTongue"],
              },
              {
                guard: "isPromptedPlayer",
                target: "idle",
                actions: "clearOffWithTongueStatus",
              },
            ],
          },
        },
      },
    },
  },
});

// =============================================================================
// Export Types
// =============================================================================

export type GameMachine = typeof gameMachine;

// Re-export the snapshot type from types.ts for simplicity
export type { GameSnapshot as GameMachineSnapshot } from "./types";
