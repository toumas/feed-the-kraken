/**
 * XState V5 Game Machine Definition
 *
 * Main state machine for the Feed the Kraken game.
 * Server-side authoritative state management.
 *
 * In XState v5, we define actions inline in the setup() configuration
 * to ensure proper type inference. The rules are named functions above the
 * setup, which hands them the event and status their stage always has.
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
import { BOT_ID_PREFIX, isBot, MIN_PLAYERS, quizDuration } from "./constants";
import {
  type Denial,
  denialNotice,
  isAsker,
  isPromptedPlayer,
} from "./prompts";
import type {
  CabinRole,
  CabinSearchStatus,
  CancelCultCabinSearchEvent,
  CancelCultGunsStashEvent,
  CancelRoleSelectionEvent,
  CaptainCabinSearchStatus,
  ClaimCultCabinSearchRoleEvent,
  ConfirmCultGunsStashReadyEvent,
  ConfirmRoleEvent,
  ConversionRound,
  ConversionStatus,
  CreateLobbyEvent,
  DenialOfCommandEvent,
  FeedTheKrakenStatus,
  FloggingStatus,
  GameContext,
  GameEvent,
  GunsStashStatus,
  JoinLobbyEvent,
  KickPlayerEvent,
  LeaveLobbyEvent,
  Player,
  PlayerDisconnectedEvent,
  RespondConversionEvent,
  Ritual,
  Role,
  RoleCounts,
  RoleSelectionStatus,
  SelectRoleEvent,
  SetRoleCountsEvent,
  SetRoleDistributionModeEvent,
  StartConversionEvent,
  StartCultCabinSearchEvent,
  StartCultGunsStashEvent,
  SubmitConversionActionEvent,
  SubmitCultCabinSearchActionEvent,
  SubmitCultGunsStashActionEvent,
  SubmitCultGunsStashDistributionEvent,
  UpdateProfileEvent,
  VoyageResult,
} from "./types";

// =============================================================================
// Helper Functions
// =============================================================================

type Assignments = Record<string, Role>;
type OffWithTongueStatus = NonNullable<GameContext["offWithTongueStatus"]>;
/** A ritual whose quiz is running. */
type ActiveConversion = ConversionStatus & { round: ConversionRound };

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
 * player tried. Without a pick there is nothing to confirm.
 */
function confirmPick(
  status: RoleSelectionStatus,
  players: Player[],
  counts: RoleCounts,
  playerId: string,
): RoleSelectionStatus {
  const pick = status.selections[playerId];
  if (!pick) return status;
  const next = {
    ...status,
    selections: {
      ...status.selections,
      [playerId]: { ...pick, confirmed: true },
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

/**
 * A seat's new pick, unconfirmed until the seat confirms it. A confirmed one
 * stays: a phone shows the roles until it hears that its pick is confirmed,
 * so a quick tap may still ask for another.
 */
function pickRole(
  status: RoleSelectionStatus,
  playerId: string,
  role: Role,
): RoleSelectionStatus {
  if (status.selections[playerId]?.confirmed) return status;
  return {
    ...status,
    selections: {
      ...status.selections,
      [playerId]: { role, confirmed: false },
    },
  };
}

/** The name of a player at the table. */
const nameOf = (players: Player[], playerId: string) =>
  (players.find((p) => p.id === playerId) as Player).name;

/**
 * A cancel sends everyone back to the lobby, telling them who cancelled, and
 * when, by which a phone knows the notice its player has closed. Only a
 * player in the game may cancel (the isInGame guard).
 */
function cancelPicks(
  status: RoleSelectionStatus,
  players: Player[],
  playerId: string,
): RoleSelectionStatus {
  return {
    ...status,
    state: "CANCELLED",
    cancelledAt: Date.now(),
    cancellationReason: `actions.cancelledByPlayer|name:${nameOf(players, playerId)}`,
  };
}

/** The role counts as the crew goes from `seats` players to the next number. */
function getRoleCountsForNextPlayerCount(
  context: GameContext,
  nextPlayerCount: number,
  seats = context.players.length,
): RoleCounts {
  if (context.roleCountsCustomized) {
    return adjustRoleCountsForPlayerCount(
      context.roleCounts,
      nextPlayerCount - seats,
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
 * The players whom a leaver leaves behind. When the host leaves, the next
 * human whose
 * phone is online hosts, going around the table from the host's seat; with
 * none online, the next seat does. The last player's leave empties the room
 * instead.
 */
function unseat(context: GameContext, playerId: string) {
  const { players } = context;
  const others = players.filter((p) => p.id !== playerId);
  if (!isHostId(context, playerId)) return others;
  const after = players.findIndex((p) => p.isHost);
  const next = [...others.slice(after), ...others.slice(0, after)];
  const heir = next.find((p) => p.isOnline && !isBot(p.id)) ?? next[0];
  return others.map((p) => (p === heir ? { ...p, isHost: true } : p));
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

/**
 * JOIN_LOBBY: a new seat, or the player's own again, whose profile only
 * UPDATE_PROFILE changes. Joining makes up for having been removed.
 */
function addPlayer(
  context: GameContext,
  { playerId, playerName, playerPhoto }: JoinLobbyEvent,
) {
  const { players, kickedPlayerIds } = context;
  if (players.some((p) => p.id === playerId))
    return { players: setOnline(players, playerId, true) };
  return {
    ...seat(context, [
      ...players,
      createPlayer(playerId, playerName, playerPhoto, false),
    ]),
    kickedPlayerIds: kickedPlayerIds.filter((id) => id !== playerId),
  };
}

/** KICK_PLAYER: the seat goes, and the game remembers whose it was. */
function kickPlayer(context: GameContext, targetPlayerId: string) {
  return {
    ...seat(
      context,
      context.players.filter((p) => p.id !== targetPlayerId),
    ),
    kickedPlayerIds: [...context.kickedPlayerIds, targetPlayerId],
  };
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

/**
 * Adds a result that came just now, for every phone to show until closed. No
 * two of a voyage's results have come at the same time.
 */
const withResult = (
  results: VoyageResult[],
  result: VoyageResult extends infer R
    ? R extends VoyageResult
      ? Omit<R, "at">
      : never
    : never,
) => [
  ...results,
  {
    ...result,
    at: Math.max(Date.now(), (results.at(-1)?.at ?? 0) + 1),
  } as VoyageResult,
];

const withoutRituals = (results: VoyageResult[]) =>
  results.filter((r) => r.kind !== "ritual");

/** Outside a voyage: nothing of one, no deal and no picks. */
const NO_VOYAGE = {
  ...VOYAGE_START,
  assignments: undefined,
  originalRoles: undefined,
  captainId: undefined,
  departed: {},
  results: [],
  roleSelectionStatus: undefined,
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
function beginVoyage(context: GameContext, assignments: Assignments) {
  return {
    assignments,
    captainId:
      context.players[Math.floor(Math.random() * context.players.length)].id,
    originalRoles: { ...assignments },
    results: withResult([], { kind: "captain" }),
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
 * RESET_GAME: the voyage's dealt roles and Captain with the announcement,
 * every seat back in the game as dealt, and nothing else of the voyage kept.
 */
function resetVoyage(context: GameContext) {
  return {
    ...VOYAGE_START,
    assignments: { ...context.originalRoles },
    results: context.results.filter((r) => r.kind === "captain"),
    players: context.players.map(freshSeat),
  };
}

/**
 * BACK_TO_LOBBY: every seat fresh and without a role, and nothing of the
 * voyage kept. The role counts, which stayed as dealt, follow those who left.
 */
function endVoyage(context: GameContext) {
  const { players, originalRoles } = context;
  const dealt = Object.keys(originalRoles as Assignments).length;
  return {
    ...NO_VOYAGE,
    players: players.map(freshSeat),
    ...(players.length < dealt && {
      roleCounts: getRoleCountsForNextPlayerCount(
        context,
        players.length,
        dealt,
      ),
    }),
  };
}

// A ritual, quiz, request, search, stash or pick still waiting on the table.
const isOpen = ({ state }: { state: string }) =>
  state !== "COMPLETED" && state !== "CANCELLED";

/**
 * LEAVE_LOBBY during a voyage: the player is gone at once, and whatever
 * waited on the table is cancelled as its own cancel would cancel it,
 * naming who left. Nobody who has left answers anything, so it would
 * otherwise wait for good. The role counts stay as dealt, which is what
 * Team Composition shows. The voyage's results and the role cards go on
 * naming who left, so it remembers them.
 */
function walkOut(context: GameContext, playerId: string): Partial<GameContext> {
  const { players } = context;
  const { name, photoUrl } = players.find((p) => p.id === playerId) as Player;
  const ritual = context.conversionStatus;
  const cabin = context.cabinSearchStatus;
  const guns = context.gunsStashStatus;
  const ask = context.feedTheKrakenStatus;
  // The Captain's search, flogging and Off with the Tongue are withdrawn.
  const withdraw = <T extends { state: string }>(status?: T) =>
    status && isOpen(status) ? undefined : status;
  return {
    players: unseat(context, playerId),
    departed: { ...context.departed, [playerId]: { name, photoUrl } },
    ...(ask && isOpen(ask) && cancelFeedTheKraken(ask)),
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

/** LEAVE_LOBBY as roles are picked: the others are back in the lobby. */
function leavePicks(context: GameContext, playerId: string) {
  return {
    ...seat(context, unseat(context, playerId)),
    roleSelectionStatus: cancelPicks(
      context.roleSelectionStatus as RoleSelectionStatus,
      context.players,
      playerId,
    ),
  };
}

// =============================================================================
// Initial Context
// =============================================================================

/** An empty room, new or left by everyone: it keeps nothing it was used for. */
const initialContext: GameContext = {
  ...NO_VOYAGE,
  code: "",
  players: [],
  kickedPlayerIds: [],
  roleDistributionMode: "automatic",
  roleCounts: getDefaultRoleCountsForPlayerCount(0),
  roleCountsCustomized: false,
};

// =============================================================================
// Machine Setup with Inline Actions for Type Safety
// =============================================================================

function setOnline(players: Player[], playerId: string, isOnline: boolean) {
  return players.map((p) => (p.id === playerId ? { ...p, isOnline } : p));
}

/**
 * Whether the Cult Leader still plays. Without one, eliminated or gone from
 * the voyage, a ritual converts nobody and a stash hands out no guns.
 */
const hasCultLeader = (players: Player[], assignments: Assignments) =>
  players.some((p) => assignments[p.id] === "CULT_LEADER" && !p.isEliminated);

/** Only the Cult Leader can choose, and only an eligible target. */
function pickConversionTarget(
  context: GameContext,
  assignments: Assignments,
  round: ConversionRound,
  playerId: string,
  targetId: string | undefined,
): ConversionRound {
  if (assignments[playerId] !== "CULT_LEADER") return round;
  const target = context.players.find((player) => player.id === targetId);
  if (!target || !isEligibleConversionTarget(context, target)) return round;
  return { ...round, leaderChoice: target.id };
}

/**
 * Converts the leader's choice, or a random eligible target when the choice
 * is missing or no longer eligible. With no Cult Leader or nobody eligible,
 * the ritual converts nobody but still uses up a conversion.
 */
function completeConversion(
  context: GameContext,
  assignments: Assignments,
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
  const convertedPlayerId = target?.id ?? null;
  // A ritual that converts nobody still counts and still lists who was right,
  // so nothing public shows that the leader is gone or the targets have run
  // out.
  const finished = {
    conversionCount: context.conversionCount + 1,
    conversionStatus: {
      ...status,
      state: "COMPLETED" as const,
      round: {
        ...round,
        leaderChoice: convertedPlayerId, // Ensure leaderChoice is set for UI
        result: { convertedPlayerId, correctAnswers },
      },
    },
  };
  if (!target) return finished;
  return {
    ...finished,
    assignments: { ...assignments, [target.id]: "CULTIST" },
    // Track all converted players (including original Cultists who now know the leader)
    convertedPlayerIds: [...context.convertedPlayerIds, target.id],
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

/**
 * One message of the ritual's quiz: an answer is saved only when there is
 * one, and any action but these two changes nothing.
 */
function submitConversionAction(
  context: GameContext,
  assignments: Assignments,
  status: ActiveConversion,
  { playerId, action, targetId, answer }: SubmitConversionActionEvent,
): ConversionStatus {
  if (action === "PICK_PLAYER")
    return {
      ...status,
      round: pickConversionTarget(
        context,
        assignments,
        status.round,
        playerId,
        targetId,
      ),
    };
  return action === "ANSWER_QUIZ" && answer
    ? { ...status, round: answerQuiz(status.round, playerId, answer) }
    : status;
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
    results,
  }: GameContext,
  status: CaptainCabinSearchStatus,
): Partial<GameContext> {
  const { searcherId, targetPlayerId: target } = status;
  const result = {
    role: assignments[target],
    originalRole: originalRoles[target],
  };
  return {
    captainCabinSearchStatus: { ...status, state: "COMPLETED", result },
    results: withResult(results, {
      kind: "search",
      searcherId,
      targetPlayerId: target,
      ...result,
    }),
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
  { players, results }: GameContext,
  status: FloggingStatus,
  assignments: Assignments,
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
    results: withResult(results, {
      kind: "flogging",
      targetPlayerId: targetId,
      notRole,
    }),
    players: players.map((p) =>
      p.id === targetId ? { ...p, notRole, isUnconvertible: true } : p,
    ),
  };
}

function executeOffWithTongue(
  players: Player[],
  status: OffWithTongueStatus,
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
  { players, feedTheKrakenCount, results }: GameContext,
  status: FeedTheKrakenStatus,
  assignments: Assignments,
): Partial<GameContext> {
  const { targetPlayerId } = status;
  const result = {
    targetPlayerId,
    cultVictory: assignments[targetPlayerId] === "CULT_LEADER",
  };
  return {
    feedTheKrakenStatus: { ...status, state: "COMPLETED", result },
    results: withResult(results, { kind: "feeding", ...result }),
    players: players.map((p) =>
      p.id === targetPlayerId ? { ...p, isEliminated: true } : p,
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
  assignments: Assignments,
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
  assignments: Assignments,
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

// What the machine holds and takes, for the compiler alone: nothing at run
// time reads it, so nothing is there.
const TYPES = {} as { types: { context: GameContext; events: GameEvent } };

export const gameMachine = setup({
  ...TYPES,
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
    hasDealtRoles: ({ context }) => context.originalRoles !== undefined,
    canSetRoleCounts: ({ context, event }) =>
      canSetRoleCounts(context, event as SetRoleCountsEvent),
    canSetMode: ({ context, event }) =>
      canSetMode(context, event as SetRoleDistributionModeEvent),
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
    cabinSearchCancelled: ({ context }) =>
      context.cabinSearchStatus?.state === "CANCELLED",
    gunsStashAllReady: ({ context }) =>
      context.gunsStashStatus !== undefined &&
      gunsStashAllReady(context.gunsStashStatus, context.players),
    gunsStashNotUsed: ({ context }) => context.isGunsStashUsed !== true,
    cabinSearchNotUsed: ({ context }) => context.isCultCabinSearchUsed !== true,
    floggingNotUsed: ({ context }) => context.isFloggingUsed !== true,
    cultWon: ({ context }) => cultWon(context),
    // The sender still holds a seat at the table.
    atTable: ({ context, event }) =>
      context.players.some(
        (p) => p.id === (event as { playerId?: string }).playerId,
      ),
    // Start events name their sender in initiatorId.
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
    lastPlayerLeaving: ({ context, event }) =>
      context.players.every(
        (p) => p.id === (event as LeaveLobbyEvent).playerId,
      ),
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
    // The definition below runs each action only on the message it names, and
    // in the stage whose status it reads. The first new seat is the host's.
    openLobby: assign(({ context, event }) => {
      const { code, playerId, playerName, playerPhoto } =
        event as CreateLobbyEvent;
      return {
        code,
        ...seat(context, [
          createPlayer(playerId, playerName, playerPhoto, true),
        ]),
      };
    }),

    emptyRoom: assign(initialContext),

    addPlayer: assign(({ context, event }) =>
      addPlayer(context, event as JoinLobbyEvent),
    ),

    removePlayer: assign(({ context, event }) =>
      seat(context, unseat(context, (event as LeaveLobbyEvent).playerId)),
    ),

    kickPlayer: assign(({ context, event }) =>
      kickPlayer(context, (event as KickPlayerEvent).targetPlayerId),
    ),

    updateProfile: assign(({ context, event }) =>
      setProfile(context, event as UpdateProfileEvent),
    ),

    addBot: assign(({ context }) => seatBot(context)),

    setRoleDistributionMode: assign(({ event }) => ({
      roleDistributionMode: (event as SetRoleDistributionModeEvent).mode,
    })),

    setRoleCounts: assign(({ event }) => ({
      roleCounts: { ...(event as SetRoleCountsEvent).counts },
      roleCountsCustomized: true,
    })),

    resetRoleCounts: assign(({ context }) => tableRoleCounts(context)),

    // Role assignment actions
    assignRolesAutomatic: assign(({ context }) => dealRoles(context)),

    initManualRoleSelection: assign(({ context }) => ({
      roleSelectionStatus: openRoleSelection(context.roleCounts),
    })),

    selectRole: assign(({ context, event }) => {
      const { playerId, role } = event as SelectRoleEvent;
      return {
        roleSelectionStatus: pickRole(
          context.roleSelectionStatus as RoleSelectionStatus,
          playerId,
          role,
        ),
      };
    }),

    confirmRole: assign(({ context, event }) => ({
      roleSelectionStatus: confirmPick(
        context.roleSelectionStatus as RoleSelectionStatus,
        context.players,
        context.roleCounts,
        (event as ConfirmRoleEvent).playerId,
      ),
    })),

    finalizeManualRoles: assign(({ context }) => dealSelectedRoles(context)),

    cancelRoleSelection: assign(({ context, event }) => ({
      roleSelectionStatus: cancelPicks(
        context.roleSelectionStatus as RoleSelectionStatus,
        context.players,
        (event as CancelRoleSelectionEvent).playerId,
      ),
    })),

    // A new ritual puts away the results of the ones before it.
    putAwayRituals: assign(({ context }) => ({
      results: withoutRituals(context.results),
    })),

    // Whoever asks again has read the last answer.
    putAwayDenial: assign(({ context, event }) => ({
      results: context.results.filter(
        (r) =>
          r.kind !== "denied" || r.to !== (event as TargetedRequest).playerId,
      ),
    })),

    // The asker may be away, so the answer waits for them with the results.
    // Read from the request, before the next action closes it.
    tellAsker: assign(({ context, event }) => ({
      results: withResult(context.results, {
        kind: "denied",
        ...(denialNotice(context, event) as Denial),
      }),
    })),

    // However a ritual ends, its outcome is on its own status.
    recordRitual: assign(({ context }, ritual: Ritual) => ({
      results: withResult(context.results, { kind: "ritual", ritual }),
    })),

    // Conversion actions
    startConversion: assign(({ event }) => ({
      conversionStatus: startRitual(
        (event as StartConversionEvent).initiatorId,
      ),
    })),

    respondConversion: assign(({ context, event }) => {
      const { playerId, accept } = event as RespondConversionEvent;
      return {
        conversionStatus: answerRitual(
          context.players,
          context.conversionStatus as ConversionStatus,
          playerId,
          accept,
        ),
      };
    }),

    submitConversionAction: assign(({ context, event }) => ({
      conversionStatus: submitConversionAction(
        context,
        context.assignments as Assignments,
        context.conversionStatus as ActiveConversion,
        event as SubmitConversionActionEvent,
      ),
    })),

    completeConversion: assign(({ context }) => {
      const status = context.conversionStatus as ActiveConversion;
      const { round } = status;
      return completeConversion(
        context,
        context.assignments as Assignments,
        status,
        round,
        scoreQuiz(round.playerQuestions, round.playerAnswers),
      );
    }),

    // Captain's Cabin Search actions (role reveal)
    startCaptainCabinSearch: assign(({ event }) => ({
      captainCabinSearchStatus: askCabinSearch(event as CabinSearchRequest),
    })),

    completeCaptainCabinSearch: assign(({ context }) =>
      completeCabinSearch(
        context,
        context.captainCabinSearchStatus as CaptainCabinSearchStatus,
      ),
    ),

    clearCaptainCabinSearchStatus: assign({
      captainCabinSearchStatus: undefined,
    }),

    // Cult cabin search actions
    startCultCabinSearch: assign(({ event }) => ({
      cabinSearchStatus: startCultCabinSearch(
        (event as StartCultCabinSearchEvent).initiatorId,
      ),
    })),

    // A saved game may hold a setup without its status: a claim then changes
    // nothing. The last claim starts the quiz or cancels the search.
    claimCabinSearchRole: assign(({ context, event }) => {
      const { playerId, role } = event as ClaimCultCabinSearchRoleEvent;
      const status = context.cabinSearchStatus;
      return {
        cabinSearchStatus:
          status &&
          resolveCabinSetup(
            context.players,
            claimCabinSearchRole(status, playerId, role),
          ),
      };
    }),

    submitCabinSearchAnswer: assign(({ context, event }) => {
      const { playerId, answer } = event as SubmitCultCabinSearchActionEvent;
      return {
        cabinSearchStatus: answerCabinQuiz(
          context.cabinSearchStatus as CabinSearchStatus,
          playerId,
          answer,
        ),
      };
    }),

    completeCabinSearch: assign(({ context }) =>
      finishCabinSearch(context.cabinSearchStatus as CabinSearchStatus),
    ),

    cancelCabinSearch: assign(({ context, event }) => ({
      cabinSearchStatus: cancelCabinSearch(
        context.cabinSearchStatus as CabinSearchStatus,
        nameOf(context.players, (event as CancelCultCabinSearchEvent).playerId),
      ),
    })),

    // Guns stash actions
    startGunsStash: assign(({ event }) => ({
      gunsStashStatus: startGunsStash(
        (event as StartCultGunsStashEvent).initiatorId,
      ),
    })),

    confirmGunsStashReady: assign(({ context, event }) => ({
      gunsStashStatus: confirmGunsStashReady(
        context.gunsStashStatus as GunsStashStatus,
        (event as ConfirmCultGunsStashReadyEvent).playerId,
      ),
    })),

    // Called automatically when all cult members are ready
    startGunsDistribution: assign(({ context }) => ({
      gunsStashStatus: startGunsDistribution(
        context.gunsStashStatus as GunsStashStatus,
        context.players,
      ),
    })),

    submitGunsDistribution: assign(({ context, event }) => {
      const { playerId, distribution } =
        event as SubmitCultGunsStashDistributionEvent;
      return {
        gunsStashStatus: submitGunsDistribution(
          context,
          context.assignments as Assignments,
          context.gunsStashStatus as GunsStashStatus,
          playerId,
          distribution,
        ),
      };
    }),

    submitGunsStashAnswer: assign(({ context, event }) => {
      const { playerId, answer } = event as SubmitCultGunsStashActionEvent;
      return {
        gunsStashStatus: submitGunsStashAnswer(
          context.gunsStashStatus as GunsStashStatus,
          playerId,
          answer,
        ),
      };
    }),

    completeGunsStash: assign(({ context }) =>
      completeGunsStash(
        context,
        context.assignments as Assignments,
        context.gunsStashStatus as GunsStashStatus,
      ),
    ),

    cancelGunsStash: assign(({ context, event }) => ({
      gunsStashStatus: cancelGunsStash(
        context.gunsStashStatus as GunsStashStatus,
        nameOf(context.players, (event as CancelCultGunsStashEvent).playerId),
      ),
    })),

    // Flogging actions
    startFlogging: assign(({ event }) => ({
      floggingStatus: askForRemoval(event as RemovalRequest),
    })),

    executeFlogging: assign(({ context }) =>
      executeFlogging(
        context,
        context.floggingStatus as FloggingStatus,
        context.assignments as Assignments,
      ),
    ),

    clearFloggingStatus: assign({ floggingStatus: undefined }),

    // Off with the Tongue actions
    startOffWithTongue: assign(({ event }) => ({
      offWithTongueStatus: askForRemoval(event as RemovalRequest),
    })),

    executeOffWithTongue: assign(({ context }) =>
      executeOffWithTongue(
        context.players,
        context.offWithTongueStatus as OffWithTongueStatus,
      ),
    ),

    // Feed The Kraken actions
    startFeedTheKraken: assign(({ event }) => ({
      feedTheKrakenStatus: askForRemoval(event as RemovalRequest),
    })),

    cancelFeedTheKraken: assign(({ context }) =>
      cancelFeedTheKraken(context.feedTheKrakenStatus as FeedTheKrakenStatus),
    ),

    executeFeedTheKraken: assign(({ context }) =>
      executeFeedTheKraken(
        context,
        context.feedTheKrakenStatus as FeedTheKrakenStatus,
        context.assignments as Assignments,
      ),
    ),

    clearOffWithTongueStatus: assign({ offWithTongueStatus: undefined }),
    resetGame: assign(({ context }) => resetVoyage(context)),

    backToLobby: assign(({ context }) => endVoyage(context)),
    walkOut: assign(({ context, event }) =>
      walkOut(context, (event as LeaveLobbyEvent).playerId),
    ),
    leavePicks: assign(({ context, event }) =>
      leavePicks(context, (event as LeaveLobbyEvent).playerId),
    ),

    // Connection handling
    playerDisconnected: assign(({ context, event }) => ({
      players: setOnline(
        context.players,
        (event as PlayerDisconnectedEvent).playerId,
        false,
      ),
    })),

    eliminatePlayer: assign(({ context, event }) => ({
      players: context.players.map((p) =>
        p.id === (event as DenialOfCommandEvent).playerId
          ? { ...p, isEliminated: true }
          : p,
      ),
    })),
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
              actions: "openLobby",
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
                actions: "emptyRoom",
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
          guard: "atTable",
          actions: "addPlayer",
        },
        // A leave always counts: a voyage admits only its own players, so
        // once the last one leaves the room must open again, and nothing
        // may keep waiting on a player who has gone.
        LEAVE_LOBBY: [
          {
            guard: "lastPlayerLeaving",
            target: "#game.lobby.empty",
            actions: "emptyRoom",
          },
          { guard: "atTable", target: ".idle", actions: "walkOut" },
        ],
        // An unfinished manual deal has no initial game state to restore.
        RESET_GAME: {
          guard: and(["isHost", "hasDealtRoles"]),
          target: ".idle",
          actions: "resetGame",
        },
        // The host ends the voyage whatever it waits for.
        BACK_TO_LOBBY: {
          guard: and(["isHost", "hasDealtRoles"]),
          target: "#game.lobby.waiting",
          actions: "backToLobby",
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
            // Only a player with a seat has a pick to confirm.
            CONFIRM_ROLE: { actions: "confirmRole" },
            CANCEL_ROLE_SELECTION: {
              guard: "isInGame",
              target: "#game.lobby.waiting",
              actions: "cancelRoleSelection",
            },
            // A deal needs five seats, so whoever leaves, others stay.
            LEAVE_LOBBY: {
              guard: "atTable",
              target: "#game.lobby.waiting",
              actions: "leavePicks",
            },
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
              actions: ["putAwayDenial", "startCaptainCabinSearch"],
            },
            FLOGGING_REQUEST: {
              guard: and(["floggingNotUsed", "canAsk"]),
              target: "floggingAction",
              actions: ["putAwayDenial", "startFlogging"],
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
              actions: ["putAwayDenial", "startFeedTheKraken"],
            },
            OFF_WITH_TONGUE_REQUEST: {
              guard: and(["offWithTongueNotUsed", "canAsk"]),
              target: "offWithTongueAction",
              actions: ["putAwayDenial", "startOffWithTongue"],
            },
          },
        },

        conversion: {
          entry: "putAwayRituals",
          exit: { type: "recordRitual", params: "conversion" },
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
                actions: ["tellAsker", "clearCaptainCabinSearchStatus"],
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
                actions: ["tellAsker", "clearFloggingStatus"],
              },
            ],
          },
        },

        cultCabinSearch: {
          entry: "putAwayRituals",
          exit: { type: "recordRitual", params: "cabinSearch" },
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
                  actions: "cancelCabinSearch",
                },
                CLAIM_CULT_CABIN_SEARCH_ROLE: {
                  guard: "isInGame",
                  actions: "claimCabinSearchRole",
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
          entry: "putAwayRituals",
          exit: { type: "recordRitual", params: "gunsStash" },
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
                actions: ["tellAsker", "cancelFeedTheKraken"],
              },
            ],
          },
        },

        // The Cult won: only a reset, Back to Lobby or a leave changes anything.
        over: {},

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
                actions: ["tellAsker", "clearOffWithTongueStatus"],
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
