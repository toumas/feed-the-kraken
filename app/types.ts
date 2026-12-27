import type { VoyageResult } from "../party/machine/types";

// --- Types ---
export type { VoyageResult };
export type ViewState = "HOME" | "JOIN" | "LOBBY" | "GAME" | "PROFILE_SETUP";

export type Player = {
  id: string;
  name: string;
  photoUrl: string | null;
  isHost: boolean;
  isOnline: boolean;
  isEliminated: boolean;
  isUnconvertible: boolean;
  notRole: Role | null;
  hasTongue: boolean; // true by default, false when silenced by "off with the tongue" action
};

export type LobbyState = {
  code: string;
  players: Player[];
  status: "WAITING" | "PLAYING";
  departed?: Record<string, Pick<Player, "name" | "photoUrl">>; // Who has left the voyage
  results?: VoyageResult[]; // What the voyage has produced to read, oldest first
  roleDistributionMode?: "automatic" | "manual"; // Defaults to "automatic"
  roleCounts?: RoleCounts;
  roleCountsCustomized?: boolean;
  roleSelectionStatus?: {
    state: "SELECTING" | "COMPLETED" | "CANCELLED";
    availableRoles: Role[]; // Pool of roles remaining to pick from
    selections: Record<string, { role: Role; confirmed: boolean }>;
    cancellationReason?: string;
    cancelledAt?: number;
    // Everyone confirmed picks that did not match and chooses again.
    unmatched?: boolean;
  };
  assignments?: Record<string, Role>;
  originalRoles?: Record<string, Role>;
  isFloggingUsed?: boolean;
  isGunsStashUsed?: boolean;
  isCultCabinSearchUsed?: boolean;
  isOffWithTongueUsed?: boolean;
  floggingStatus?: {
    initiatorId: string;
    targetPlayerId: string;
    state: "PENDING" | "COMPLETED" | "CANCELLED";
    result?: { notRole: Role };
  };
  offWithTongueStatus?: {
    initiatorId: string;
    targetPlayerId: string;
    state: "PENDING" | "COMPLETED" | "CANCELLED";
  };
  conversionCount?: number;
  feedTheKrakenCount?: number;
  cabinSearchCount?: number;
  convertedPlayerIds?: string[]; // All players who have been successfully converted
  conversionStatus?: {
    initiatorId: string;
    responses: Record<string, boolean>;
    state: "PENDING" | "ACTIVE" | "COMPLETED" | "CANCELLED";
    cancellationReason?: string;
    round?: {
      startTime: number;
      duration: number;
      endTime: number; // startTime + duration for client-side timer sync
      playerQuestions: Record<string, number>; // playerId -> questionIndex
      leaderChoice: string | null;
      playerAnswers: Record<string, string>; // playerId -> answer
      result?: {
        convertedPlayerId: string | null;
        correctAnswers: string[]; // list of playerIds
      };
    };
  };
  captainCabinSearchStatus?: {
    searcherId: string;
    targetPlayerId: string;
    state: "PENDING" | "COMPLETED" | "CANCELLED";
    result?: { role: Role; originalRole?: Role };
  };
  cabinSearchStatus?: {
    initiatorId: string;
    claims: Record<string, "CAPTAIN" | "NAVIGATOR" | "LIEUTENANT" | "CREW">;
    state: "SETUP" | "ACTIVE" | "COMPLETED" | "CANCELLED";
    cancellationReason?: string;
    startTime?: number; // For the 30s timer
    endTime?: number; // startTime + 30000 for client-side timer sync
    playerQuestions?: Record<string, number>; // playerId -> questionIndex
    playerAnswers?: Record<string, string>; // playerId -> answer
    result?: {
      correctAnswers: string[]; // list of playerIds
    };
  };
  gunsStashStatus?: {
    state: "WAITING_FOR_PLAYERS" | "DISTRIBUTION" | "COMPLETED" | "CANCELLED";
    readyPlayers: string[]; // List of playerIds who have Pressed "Ready"
    startTime?: number; // For the timer during distribution
    endTime?: number; // startTime + 30000 for client-side timer sync
    distribution?: Record<string, number>; // playerId -> number of guns given
    playerQuestions?: Record<string, number>; // playerId -> questionIndex
    playerAnswers?: Record<string, string>; // playerId -> answer
    results?: {
      correctAnswers: string[]; // list of playerIds
    };
    cancellationReason?: string;
  };
  feedTheKrakenStatus?: {
    initiatorId: string;
    targetPlayerId: string;
    state: "PENDING" | "COMPLETED" | "CANCELLED";
    result?: {
      targetPlayerId: string;
      cultVictory: boolean;
    };
  };
  feedTheKrakenResult?: {
    targetPlayerId: string;
    cultVictory: boolean;
  };
  captainId?: string;
};

export type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";

export type MessagePayload =
  | {
      type: "CREATE_LOBBY";
      playerId: string;
      playerName: string;
      playerPhoto: string | null;
    }
  | {
      type: "JOIN_LOBBY";
      playerId: string;
      playerName: string;
      playerPhoto: string | null;
      returning?: boolean; // The phone reconnects by itself
      seatedOnly?: boolean; // Only to the seat the player has
    }
  | {
      type: "UPDATE_PROFILE";
      playerId: string;
      name: string;
      photoUrl: string | null;
    }
  | { type: "ADD_BOT" }
  | { type: "LEAVE_LOBBY"; playerId?: string }
  | { type: "KICK_PLAYER"; playerId: string; targetPlayerId: string }
  | { type: "START_GAME"; playerId: string }
  | { type: "GAME_STARTED"; assignments?: Record<string, Role> }
  | { type: "DENIAL_OF_COMMAND"; playerId: string }
  | {
      type: "CABIN_SEARCH_REQUEST";
      playerId: string;
      targetPlayerId: string;
    }
  | { type: "CABIN_SEARCH_PROMPT"; searcherId: string; searcherName: string }
  | { type: "CABIN_SEARCH_RESPONSE"; searcherId: string; confirmed: boolean }
  | {
      type: "CABIN_SEARCH_RESULT";
      targetPlayerId: string;
      role: Role;
      originalRole?: Role;
    }
  | {
      type: "CABIN_SEARCH_RESULT";
      targetPlayerId: string;
      role: Role;
      originalRole?: Role;
    }
  | {
      type: "CABIN_SEARCH_RESULT";
      targetPlayerId: string;
      role: Role;
      originalRole?: Role;
    }
  | { type: "FLOGGING_REQUEST"; targetPlayerId: string }
  | { type: "FLOGGING_CONFIRMATION_REQUEST"; hostId: string; hostName: string }
  | {
      type: "FLOGGING_CONFIRMATION_RESPONSE";
      hostId: string;
      confirmed: boolean;
    }
  | { type: "FLOGGING_PROMPT"; targetPlayerId: string; options: Role[] }
  | { type: "FLOGGING_REVEAL"; targetPlayerId: string; revealedRole: Role }
  | { type: "FLOGGING_REVEAL"; targetPlayerId: string; revealedRole: Role }
  | { type: "FLOGGING_REVEAL"; targetPlayerId: string; revealedRole: Role }
  | { type: "START_CONVERSION"; initiatorId: string }
  | { type: "RESPOND_CONVERSION"; playerId: string; accept: boolean }
  | {
      type: "SUBMIT_CONVERSION_ACTION";
      playerId: string;
      action: "PICK_PLAYER" | "ANSWER_QUIZ";
      targetId?: string;
      answer?: string;
    }
  | {
      type: "CONVERSION_UPDATE";
      status: LobbyState["conversionStatus"];
    }
  | { type: "CONVERSION_RESULT"; success: boolean }
  | { type: "START_CULT_CABIN_SEARCH"; initiatorId: string }
  | {
      type: "CLAIM_CULT_CABIN_SEARCH_ROLE";
      playerId: string;
      role: "CAPTAIN" | "NAVIGATOR" | "LIEUTENANT" | "CREW";
    }
  | {
      type: "SUBMIT_CULT_CABIN_SEARCH_ACTION";
      playerId: string;
      answer: string;
    }
  | { type: "CANCEL_CULT_CABIN_SEARCH"; playerId: string }
  | { type: "START_CULT_GUNS_STASH"; initiatorId: string }
  | { type: "CONFIRM_CULT_GUNS_STASH_READY"; playerId: string }
  | {
      type: "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION";
      playerId: string;
      distribution: Record<string, number>;
    }
  | {
      type: "SUBMIT_CULT_GUNS_STASH_ACTION";
      playerId: string;
      answer: string;
    }
  | { type: "CANCEL_CULT_GUNS_STASH"; playerId: string }
  | { type: "CANCEL_REMOVAL_REQUEST"; playerId: string }
  | { type: "RESET_GAME" }
  | { type: "BACK_TO_LOBBY"; playerId: string }
  | {
      type: "FEED_THE_KRAKEN_REQUEST";
      playerId: string;
      targetPlayerId: string;
    }
  | {
      type: "FEED_THE_KRAKEN_RESPONSE";
      captainId: string;
      confirmed: boolean;
    }
  | {
      type: "FEED_THE_KRAKEN_RESPONSE";
      captainId: string;
      confirmed: boolean;
    }
  | {
      type: "OFF_WITH_TONGUE_REQUEST";
      playerId: string;
      targetPlayerId: string;
    }
  | {
      type: "OFF_WITH_TONGUE_PROMPT";
      captainId: string;
      captainName: string;
    }
  | {
      type: "OFF_WITH_TONGUE_RESPONSE";
      captainId: string;
      confirmed: boolean;
    }
  | { type: "OFF_WITH_TONGUE_RESULT"; targetPlayerId: string }
  | { type: "OFF_WITH_TONGUE_RESULT"; targetPlayerId: string }
  | {
      type: "SET_ROLE_DISTRIBUTION_MODE";
      playerId: string;
      mode: "automatic" | "manual";
    }
  | { type: "SET_ROLE_COUNTS"; playerId: string; counts: RoleCounts }
  | { type: "RESET_ROLE_COUNTS"; playerId: string }
  | { type: "SELECT_ROLE"; playerId: string; role: Role }
  | { type: "CONFIRM_ROLE"; playerId: string }
  | { type: "CANCEL_ROLE_SELECTION"; playerId: string };

export type Role = "SAILOR" | "PIRATE" | "CULT_LEADER" | "CULTIST";

export type RoleCounts = Record<Role, number>;

// --- Constants ---
export const MIN_PLAYERS = 5;

/** The length of every lobby's code. */
export const CODE_LENGTH = 6;

/** The longest name a player may have, counted as an input's maxLength. */
export const MAX_NAME_LENGTH = 20;
