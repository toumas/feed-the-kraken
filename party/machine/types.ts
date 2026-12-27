/**
 * XState V5 Game Machine Type Contracts
 *
 * This file defines the TypeScript types for the XState game machine.
 * These types ensure type-safety across the server and define the
 * contract for machine context, events, and snapshots.
 */

// =============================================================================
// Core Role Types
// =============================================================================

export type Role = "SAILOR" | "PIRATE" | "CULT_LEADER" | "CULTIST";
export type CabinRole = "CAPTAIN" | "NAVIGATOR" | "LIEUTENANT" | "CREW";
export type RoleCounts = Record<Role, number>;

// =============================================================================
// Player Entity
// =============================================================================

export interface Player {
  id: string;
  name: string;
  photoUrl: string | null;
  isHost: boolean;
  isOnline: boolean;
  isEliminated: boolean;
  isUnconvertible: boolean;
  notRole: Role | null;
  hasTongue: boolean;
}

// =============================================================================
// Status Types (Sub-flows)
// =============================================================================

export interface RoleSelectionStatus {
  state: "SELECTING" | "COMPLETED" | "CANCELLED";
  availableRoles: Role[];
  selections: Record<string, { role: Role; confirmed: boolean }>;
  cancellationReason?: string;
  cancelledAt?: number;
  // Set when everyone confirmed picks that did not match and chooses again.
  unmatched?: boolean;
}

export interface ConversionStatus {
  initiatorId: string;
  responses: Record<string, boolean>;
  state: "PENDING" | "ACTIVE" | "COMPLETED" | "CANCELLED";
  cancellationReason?: string;
  round?: ConversionRound;
}

export interface ConversionRound {
  startTime: number;
  duration: number;
  endTime: number; // startTime + duration for client-side timer sync
  playerQuestions: Record<string, number>;
  leaderChoice: string | null;
  playerAnswers: Record<string, string>;
  result?: {
    convertedPlayerId: string | null;
    correctAnswers: string[];
  };
}

// Captain's Cabin Search - role reveal action
export interface CaptainCabinSearchStatus {
  searcherId: string;
  targetPlayerId: string;
  state: "PENDING" | "COMPLETED" | "CANCELLED";
  result?: {
    role: Role;
    originalRole?: Role;
  };
}

// Cult Cabin Search - quiz-based team action
export interface CabinSearchStatus {
  initiatorId: string;
  claims: Record<string, CabinRole>;
  state: "SETUP" | "ACTIVE" | "COMPLETED" | "CANCELLED";
  cancellationReason?: string;
  startTime?: number;
  endTime?: number; // startTime + 30000 for client-side timer sync
  playerQuestions?: Record<string, number>;
  playerAnswers?: Record<string, string>;
  result?: { correctAnswers: string[] };
}

export interface GunsStashStatus {
  state: "WAITING_FOR_PLAYERS" | "DISTRIBUTION" | "COMPLETED" | "CANCELLED";
  readyPlayers: string[];
  startTime?: number;
  endTime?: number; // startTime + 30000 for client-side timer sync
  distribution?: Record<string, number>;
  playerQuestions?: Record<string, number>;
  playerAnswers?: Record<string, string>;
  results?: { correctAnswers: string[] };
  cancellationReason?: string;
}

export interface FeedTheKrakenResult {
  targetPlayerId: string;
  cultVictory: boolean;
}

// =============================================================================
// XState Machine Context
// =============================================================================

export interface FloggingStatus {
  initiatorId: string;
  targetPlayerId: string;
  state: "PENDING" | "COMPLETED" | "CANCELLED";
  result?: { notRole: Role };
}

export interface FeedTheKrakenStatus {
  initiatorId: string;
  targetPlayerId: string;
  state: "PENDING" | "COMPLETED" | "CANCELLED";
  result?: {
    targetPlayerId: string;
    cultVictory: boolean;
  };
}

export type Ritual = "conversion" | "cabinSearch" | "gunsStash";

/**
 * Something the voyage has produced for its players to read. A phone shows
 * each until its player closes it, and tells them apart by when they came.
 */
export type VoyageResult = { at: number } & (
  | { kind: "captain" }
  | { kind: "ritual"; ritual: Ritual }
  | {
      kind: "search";
      searcherId: string;
      targetPlayerId: string;
      role: Role;
      originalRole: Role;
    }
  | { kind: "flogging"; targetPlayerId: string; notRole: Role }
  | { kind: "feeding"; targetPlayerId: string; cultVictory: boolean }
  /** Somebody declined what the player `to` asked for. */
  | { kind: "denied"; to: string; message: string }
);

export interface GameContext {
  code: string;
  players: Player[];
  /** Whom the host removed and who has not joined again since. */
  kickedPlayerIds: string[];
  /** Who has left the voyage, for its results and role cards to name. */
  departed: Record<string, Pick<Player, "name" | "photoUrl">>;
  /** The voyage's results, the oldest first. */
  results: VoyageResult[];
  roleDistributionMode: "automatic" | "manual";
  roleCounts: RoleCounts;
  roleCountsCustomized: boolean;
  roleSelectionStatus?: RoleSelectionStatus;
  assignments?: Record<string, Role>;
  originalRoles?: Record<string, Role>;
  isFloggingUsed: boolean;
  isGunsStashUsed: boolean;
  isCultCabinSearchUsed: boolean;
  isOffWithTongueUsed: boolean;

  conversionCount: number;
  feedTheKrakenCount: number;
  cabinSearchCount: number;
  convertedPlayerIds: string[]; // All players who have been successfully converted (including original Cultists)
  conversionStatus?: ConversionStatus;
  captainCabinSearchStatus?: CaptainCabinSearchStatus;
  cabinSearchStatus?: CabinSearchStatus;
  gunsStashStatus?: GunsStashStatus;
  floggingStatus?: FloggingStatus;
  offWithTongueStatus?: {
    initiatorId: string;
    targetPlayerId: string;
    state: "PENDING" | "COMPLETED" | "CANCELLED";
  };
  feedTheKrakenStatus?: FeedTheKrakenStatus;
  captainId?: string;
  /**
   * Only in snapshots saved before 2026-12-19, when RESET_GAME read a copy of
   * the deal here. Nothing writes it now, and viewFor keeps it from clients.
   */
  initialGameState?: unknown;
}

// =============================================================================
// XState Events
// =============================================================================

// Lobby events
export type CreateLobbyEvent = {
  type: "CREATE_LOBBY";
  playerId: string;
  playerName: string;
  playerPhoto: string | null;
  code: string; // Room code from server
};

export type JoinLobbyEvent = {
  type: "JOIN_LOBBY";
  playerId: string;
  playerName: string;
  playerPhoto: string | null;
  /** The phone reconnects by itself: nobody asked to join. */
  returning?: boolean;
  /** Only to the seat the player has: they may have left in another tab. */
  seatedOnly?: boolean;
};

export type UpdateProfileEvent = {
  type: "UPDATE_PROFILE";
  playerId: string;
  name: string;
  photoUrl: string | null;
};

export type LeaveLobbyEvent = { type: "LEAVE_LOBBY"; playerId: string };
export type KickPlayerEvent = {
  type: "KICK_PLAYER";
  playerId: string; // Host performing the kick
  targetPlayerId: string; // Player being kicked
};
export type AddBotEvent = { type: "ADD_BOT"; playerId: string };
export type SetRoleDistributionModeEvent = {
  type: "SET_ROLE_DISTRIBUTION_MODE";
  playerId: string;
  mode: "automatic" | "manual";
};
export type SetRoleCountsEvent = {
  type: "SET_ROLE_COUNTS";
  playerId: string;
  counts: RoleCounts;
};
export type ResetRoleCountsEvent = {
  type: "RESET_ROLE_COUNTS";
  playerId: string;
};

// Game start events
export type StartGameEvent = { type: "START_GAME"; playerId: string };
export type SelectRoleEvent = {
  type: "SELECT_ROLE";
  playerId: string;
  role: Role;
};
export type ConfirmRoleEvent = { type: "CONFIRM_ROLE"; playerId: string };
export type CancelRoleSelectionEvent = {
  type: "CANCEL_ROLE_SELECTION";
  playerId: string;
};

// Captain action events
export type DenialOfCommandEvent = {
  type: "DENIAL_OF_COMMAND";
  playerId: string;
};
export type CabinSearchRequestEvent = {
  type: "CABIN_SEARCH_REQUEST";
  playerId: string;
  targetPlayerId: string;
};
export type CabinSearchResponseEvent = {
  type: "CABIN_SEARCH_RESPONSE";
  playerId: string;
  searcherId: string;
  confirmed: boolean;
};
export type FloggingRequestEvent = {
  type: "FLOGGING_REQUEST";
  targetPlayerId: string;
  playerId: string;
};
export type FloggingConfirmationResponseEvent = {
  type: "FLOGGING_CONFIRMATION_RESPONSE";
  playerId: string;
  hostId: string;
  confirmed: boolean;
};

// Conversion events
export type StartConversionEvent = {
  type: "START_CONVERSION";
  initiatorId: string;
};
export type RespondConversionEvent = {
  type: "RESPOND_CONVERSION";
  playerId: string;
  accept: boolean;
};
export type SubmitConversionActionEvent = {
  type: "SUBMIT_CONVERSION_ACTION";
  playerId: string;
  action: "PICK_PLAYER" | "ANSWER_QUIZ";
  targetId?: string;
  answer?: string;
};

// Cult cabin search events
export type StartCultCabinSearchEvent = {
  type: "START_CULT_CABIN_SEARCH";
  initiatorId: string;
};
export type ClaimCultCabinSearchRoleEvent = {
  type: "CLAIM_CULT_CABIN_SEARCH_ROLE";
  playerId: string;
  role: CabinRole;
};
export type CancelCultCabinSearchEvent = {
  type: "CANCEL_CULT_CABIN_SEARCH";
  playerId: string;
};
export type SubmitCultCabinSearchActionEvent = {
  type: "SUBMIT_CULT_CABIN_SEARCH_ACTION";
  playerId: string;
  answer: string;
};

// Guns stash events
export type StartCultGunsStashEvent = {
  type: "START_CULT_GUNS_STASH";
  initiatorId: string;
};
export type ConfirmCultGunsStashReadyEvent = {
  type: "CONFIRM_CULT_GUNS_STASH_READY";
  playerId: string;
};
export type SubmitCultGunsStashDistributionEvent = {
  type: "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION";
  playerId: string;
  distribution: Record<string, number>;
};
export type SubmitCultGunsStashActionEvent = {
  type: "SUBMIT_CULT_GUNS_STASH_ACTION";
  playerId: string;
  answer: string;
};
export type CancelCultGunsStashEvent = {
  type: "CANCEL_CULT_GUNS_STASH";
  playerId: string;
};

// Feed the kraken events
export type FeedTheKrakenRequestEvent = {
  type: "FEED_THE_KRAKEN_REQUEST";
  playerId: string;
  targetPlayerId: string;
};
export type FeedTheKrakenResponseEvent = {
  type: "FEED_THE_KRAKEN_RESPONSE";
  playerId: string;
  captainId: string;
  confirmed: boolean;
};

// Off with tongue events
export type OffWithTongueRequestEvent = {
  type: "OFF_WITH_TONGUE_REQUEST";
  playerId: string;
  targetPlayerId: string;
};
export type OffWithTongueResponseEvent = {
  type: "OFF_WITH_TONGUE_RESPONSE";
  playerId: string;
  captainId: string;
  confirmed: boolean;
};

// The host calls off whichever removal request is waiting for its answer.
export type CancelRemovalRequestEvent = {
  type: "CANCEL_REMOVAL_REQUEST";
  playerId: string;
};

// Game management events
export type ResetGameEvent = { type: "RESET_GAME"; playerId: string };
export type BackToLobbyEvent = { type: "BACK_TO_LOBBY"; playerId: string };

// Internal events
// Sent by the server alone, once it restored a saved game: the timer of a
// running quiz did not survive, so the quiz takes up its countdown again.
export type ResumeQuizEvent = { type: "RESUME_QUIZ" };
export type PlayerDisconnectedEvent = {
  type: "PLAYER_DISCONNECTED";
  playerId: string;
};
// Union type of all events
export type GameEvent =
  | CreateLobbyEvent
  | JoinLobbyEvent
  | UpdateProfileEvent
  | LeaveLobbyEvent
  | KickPlayerEvent
  | AddBotEvent
  | SetRoleDistributionModeEvent
  | SetRoleCountsEvent
  | ResetRoleCountsEvent
  | StartGameEvent
  | SelectRoleEvent
  | ConfirmRoleEvent
  | CancelRoleSelectionEvent
  | DenialOfCommandEvent
  | CabinSearchRequestEvent
  | CabinSearchResponseEvent
  | FloggingRequestEvent
  | FloggingConfirmationResponseEvent
  | StartConversionEvent
  | RespondConversionEvent
  | SubmitConversionActionEvent
  | StartCultCabinSearchEvent
  | ClaimCultCabinSearchRoleEvent
  | CancelCultCabinSearchEvent
  | SubmitCultCabinSearchActionEvent
  | StartCultGunsStashEvent
  | ConfirmCultGunsStashReadyEvent
  | SubmitCultGunsStashDistributionEvent
  | SubmitCultGunsStashActionEvent
  | CancelCultGunsStashEvent
  | CancelRemovalRequestEvent
  | FeedTheKrakenRequestEvent
  | FeedTheKrakenResponseEvent
  | OffWithTongueRequestEvent
  | OffWithTongueResponseEvent
  | ResetGameEvent
  | BackToLobbyEvent
  | PlayerDisconnectedEvent
  | ResumeQuizEvent;

// =============================================================================
// State Value Types
// =============================================================================

export type LobbyStateValue = "empty" | "waiting";

export type PlayingActionStateValue =
  | "idle"
  | "roleSelection"
  | "conversion"
  | "cabinSearchAction"
  | "floggingAction"
  | "cultCabinSearch"
  | "gunsStash"
  | "feedTheKraken"
  | "offWithTongue"
  | "over";

export type GameStateValue =
  | { lobby: LobbyStateValue }
  | { playing: PlayingActionStateValue };

// =============================================================================
// Snapshot Type (for persistence and client sync)
// =============================================================================

export interface GameSnapshot {
  value: GameStateValue;
  context: GameContext;
  // Additional XState snapshot fields will be present but these are the key ones
}

// =============================================================================
// WebSocket Message Types (Server → Client)
// =============================================================================

export type ServerMessage =
  | { type: "LOBBY_UPDATE"; snapshot: GameSnapshot }
  | { type: "GAME_STARTED"; snapshot: GameSnapshot }
  | { type: "STATE_UPDATE"; snapshot: GameSnapshot }
  | { type: "ERROR"; message: string };
