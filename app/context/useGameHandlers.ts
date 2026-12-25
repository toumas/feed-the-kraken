"use client";

import { useCallback } from "react";
import type { MessagePayload, Role, RoleCounts } from "../types";

interface GameHandlersConfig {
  /** Sends a tap, and says whether it went. */
  sendMessage: (message: MessagePayload) => boolean;
  myPlayerId: string;
  cabinSearchPrompt: { searcherId: string; searcherName: string } | null;
  floggingConfirmationPrompt: { hostId: string; hostName: string } | null;
  feedTheKrakenPrompt: { captainId: string; captainName: string } | null;
  offWithTonguePrompt: { captainId: string; captainName: string } | null;
}

/**
 * One function for each thing a player can ask of the table. Each says
 * whether the tap went: the phone ignores taps while it is reconnecting, so
 * a screen moves on only after one that did.
 */
export function useGameHandlers(config: GameHandlersConfig) {
  const {
    sendMessage,
    myPlayerId,
    cabinSearchPrompt,
    floggingConfirmationPrompt,
    feedTheKrakenPrompt,
    offWithTonguePrompt,
  } = config;

  // ==========================================================================
  // Core Game Actions
  // ==========================================================================

  const handleDenialOfCommand = useCallback(
    () => sendMessage({ type: "DENIAL_OF_COMMAND", playerId: myPlayerId }),
    [sendMessage, myPlayerId],
  );

  const handleResetGame = useCallback(
    () => sendMessage({ type: "RESET_GAME" }),
    [sendMessage],
  );

  const handleBackToLobby = useCallback(
    () => sendMessage({ type: "BACK_TO_LOBBY", playerId: myPlayerId }),
    [sendMessage, myPlayerId],
  );

  // ==========================================================================
  // Captain's Cabin Search Actions
  // ==========================================================================

  const handleCabinSearch = useCallback(
    (targetPlayerId: string) =>
      sendMessage({
        type: "CABIN_SEARCH_REQUEST",
        playerId: myPlayerId,
        targetPlayerId,
      }),
    [sendMessage, myPlayerId],
  );

  const handleCabinSearchResponse = useCallback(
    (confirmed: boolean) =>
      cabinSearchPrompt !== null &&
      sendMessage({
        type: "CABIN_SEARCH_RESPONSE",
        searcherId: cabinSearchPrompt.searcherId,
        confirmed,
      }),
    [sendMessage, cabinSearchPrompt],
  );

  // ==========================================================================
  // Flogging Actions
  // ==========================================================================

  const handleFloggingRequest = useCallback(
    (targetPlayerId: string) =>
      sendMessage({ type: "FLOGGING_REQUEST", targetPlayerId }),
    [sendMessage],
  );

  const handleFloggingConfirmationResponse = useCallback(
    (confirmed: boolean) =>
      floggingConfirmationPrompt !== null &&
      sendMessage({
        type: "FLOGGING_CONFIRMATION_RESPONSE",
        hostId: floggingConfirmationPrompt.hostId,
        confirmed,
      }),
    [sendMessage, floggingConfirmationPrompt],
  );

  // ==========================================================================
  // Conversion Actions
  // ==========================================================================

  const handleStartConversion = useCallback(
    () => sendMessage({ type: "START_CONVERSION", initiatorId: myPlayerId }),
    [sendMessage, myPlayerId],
  );

  const handleRespondConversion = useCallback(
    (accept: boolean) =>
      sendMessage({
        type: "RESPOND_CONVERSION",
        playerId: myPlayerId,
        accept,
      }),
    [sendMessage, myPlayerId],
  );

  const submitConversionAction = useCallback(
    (
      action: "PICK_PLAYER" | "ANSWER_QUIZ",
      targetId?: string,
      answer?: string,
    ) =>
      sendMessage({
        type: "SUBMIT_CONVERSION_ACTION",
        playerId: myPlayerId,
        action,
        targetId,
        answer,
      }),
    [sendMessage, myPlayerId],
  );

  // ==========================================================================
  // Cult Cabin Search Actions
  // ==========================================================================

  const startCabinSearch = useCallback(
    () =>
      sendMessage({
        type: "START_CULT_CABIN_SEARCH",
        initiatorId: myPlayerId,
      }),
    [sendMessage, myPlayerId],
  );

  const claimCabinSearchRole = useCallback(
    (role: "CAPTAIN" | "NAVIGATOR" | "LIEUTENANT" | "CREW") =>
      sendMessage({
        type: "CLAIM_CULT_CABIN_SEARCH_ROLE",
        playerId: myPlayerId,
        role,
      }),
    [sendMessage, myPlayerId],
  );

  const submitCabinSearchAction = useCallback(
    (answer: string) =>
      sendMessage({
        type: "SUBMIT_CULT_CABIN_SEARCH_ACTION",
        playerId: myPlayerId,
        answer,
      }),
    [sendMessage, myPlayerId],
  );

  const cancelCabinSearch = useCallback(
    () =>
      sendMessage({
        type: "CANCEL_CULT_CABIN_SEARCH",
        playerId: myPlayerId,
      }),
    [sendMessage, myPlayerId],
  );

  // ==========================================================================
  // Guns Stash Actions
  // ==========================================================================

  const startGunsStash = useCallback(
    () =>
      sendMessage({
        type: "START_CULT_GUNS_STASH",
        initiatorId: myPlayerId,
      }),
    [sendMessage, myPlayerId],
  );

  const confirmGunsStashReady = useCallback(
    () =>
      sendMessage({
        type: "CONFIRM_CULT_GUNS_STASH_READY",
        playerId: myPlayerId,
      }),
    [sendMessage, myPlayerId],
  );

  const submitGunsStashDistribution = useCallback(
    (distribution: Record<string, number>) =>
      sendMessage({
        type: "SUBMIT_CULT_GUNS_STASH_DISTRIBUTION",
        playerId: myPlayerId,
        distribution,
      }),
    [sendMessage, myPlayerId],
  );

  const cancelGunsStash = useCallback(
    () =>
      sendMessage({
        type: "CANCEL_CULT_GUNS_STASH",
        playerId: myPlayerId,
      }),
    [sendMessage, myPlayerId],
  );

  const submitGunsStashAction = useCallback(
    (answer: string) =>
      sendMessage({
        type: "SUBMIT_CULT_GUNS_STASH_ACTION",
        playerId: myPlayerId,
        answer,
      }),
    [sendMessage, myPlayerId],
  );

  // The host calls off whichever request is waiting for an answer: a removal
  // or the Captain's Cabin Search.
  const cancelRemovalRequest = useCallback(
    () => sendMessage({ type: "CANCEL_REMOVAL_REQUEST", playerId: myPlayerId }),
    [sendMessage, myPlayerId],
  );

  // ==========================================================================
  // Feed the Kraken Actions
  // ==========================================================================

  const handleFeedTheKrakenRequest = useCallback(
    (targetPlayerId: string) =>
      sendMessage({
        type: "FEED_THE_KRAKEN_REQUEST",
        playerId: myPlayerId,
        targetPlayerId,
      }),
    [sendMessage, myPlayerId],
  );

  const handleFeedTheKrakenResponse = useCallback(
    (confirmed: boolean) =>
      feedTheKrakenPrompt !== null &&
      sendMessage({
        type: "FEED_THE_KRAKEN_RESPONSE",
        captainId: feedTheKrakenPrompt.captainId,
        confirmed,
      }),
    [sendMessage, feedTheKrakenPrompt],
  );

  // ==========================================================================
  // Off with the Tongue Actions
  // ==========================================================================

  const handleOffWithTongueRequest = useCallback(
    (targetPlayerId: string) =>
      sendMessage({
        type: "OFF_WITH_TONGUE_REQUEST",
        playerId: myPlayerId,
        targetPlayerId,
      }),
    [sendMessage, myPlayerId],
  );

  const handleOffWithTongueResponse = useCallback(
    (confirmed: boolean) =>
      offWithTonguePrompt !== null &&
      sendMessage({
        type: "OFF_WITH_TONGUE_RESPONSE",
        captainId: offWithTonguePrompt.captainId,
        confirmed,
      }),
    [sendMessage, offWithTonguePrompt],
  );

  // ==========================================================================
  // Role Selection Actions
  // ==========================================================================

  const setRoleDistributionMode = useCallback(
    (mode: "automatic" | "manual") =>
      sendMessage({
        type: "SET_ROLE_DISTRIBUTION_MODE",
        playerId: myPlayerId,
        mode,
      }),
    [sendMessage, myPlayerId],
  );

  const setRoleCounts = useCallback(
    (counts: RoleCounts) =>
      sendMessage({
        type: "SET_ROLE_COUNTS",
        playerId: myPlayerId,
        counts,
      }),
    [sendMessage, myPlayerId],
  );

  const resetRoleCounts = useCallback(
    () =>
      sendMessage({
        type: "RESET_ROLE_COUNTS",
        playerId: myPlayerId,
      }),
    [sendMessage, myPlayerId],
  );

  const selectRole = useCallback(
    (role: Role) =>
      sendMessage({
        type: "SELECT_ROLE",
        playerId: myPlayerId,
        role,
      }),
    [sendMessage, myPlayerId],
  );

  const confirmRole = useCallback(
    () =>
      sendMessage({
        type: "CONFIRM_ROLE",
        playerId: myPlayerId,
      }),
    [sendMessage, myPlayerId],
  );

  const cancelRoleSelection = useCallback(
    () =>
      sendMessage({
        type: "CANCEL_ROLE_SELECTION",
        playerId: myPlayerId,
      }),
    [sendMessage, myPlayerId],
  );

  return {
    // Core actions
    handleDenialOfCommand,
    handleResetGame,
    handleBackToLobby,
    handleCabinSearch,
    handleCabinSearchResponse,
    // Flogging
    handleFloggingRequest,
    handleFloggingConfirmationResponse,
    // Conversion
    handleStartConversion,
    handleRespondConversion,
    submitConversionAction,
    // Cult cabin search
    startCabinSearch,
    claimCabinSearchRole,
    submitCabinSearchAction,
    cancelCabinSearch,
    // Guns stash
    startGunsStash,
    confirmGunsStashReady,
    submitGunsStashDistribution,
    cancelGunsStash,
    submitGunsStashAction,
    cancelRemovalRequest,
    // Feed the kraken
    handleFeedTheKrakenRequest,
    handleFeedTheKrakenResponse,
    // Off with tongue
    handleOffWithTongueRequest,
    handleOffWithTongueResponse,
    // Role selection
    setRoleDistributionMode,
    setRoleCounts,
    resetRoleCounts,
    selectRole,
    confirmRole,
    cancelRoleSelection,
  };
}
