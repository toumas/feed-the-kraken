"use client";

import type PartySocket from "partysocket";
import usePartySocket from "partysocket/react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { debugTools } from "@/app/utils/debug-tools";
import { useTableClock } from "../hooks/useTableClock";
import { type Unread, useUnread } from "../hooks/useUnread";
import { useT } from "../i18n/client";
import {
  CODE_LENGTH,
  type ConnectionStatus,
  type LobbyState,
  type MessagePayload,
  MIN_PLAYERS,
  type Player,
  type Role,
  type RoleCounts,
} from "../types";
import type { AnonymizedGameState } from "../utils/anonymize-game-state";
import { messageText } from "../utils/message-text";
import { rehydrateGameState } from "../utils/rehydrate-game-state";
import {
  getDefaultRoleCountsForPlayerCount,
  isValidRoleCounts,
} from "../utils/role-utils";
import { createLeaving, server } from "./leaving";
import {
  ask,
  endVisit,
  latestVisit,
  type Request,
  readSeat,
  request,
  type Seat,
  send,
  settle,
  startVisit,
  takeBack,
} from "./seat";
import { useGameHandlers } from "./useGameHandlers";

export interface GameContextValue {
  // User State
  myPlayerId: string;
  myName: string;
  myPhoto: string | null;
  updateMyProfile: (name: string, photoUrl: string | null) => boolean;

  // Lobby State
  lobby: LobbyState | null;
  myRole: Role | null;
  connectionStatus: ConnectionStatus;
  /** Whether the phone has a lobby to connect to, or is in it. */
  isConnecting: boolean;
  connectToLobby: (lobbyCode: string) => void;
  createLobby: (overrideName?: string, overridePhoto?: string | null) => void;
  joinLobby: (
    codeEntered: string,
    overrideName?: string,
    overridePhoto?: string | null,
  ) => void;
  leaveLobby: () => boolean;
  /** Stays out of the lobby that the phone is still connecting to. */
  cancelConnecting: () => void;
  startGame: () => void;
  addBotPlayer: () => void;
  kickPlayer: (targetPlayerId: string) => void;

  // Game Actions. Those that return a boolean say whether the tap went: the
  // phone ignores it while it is reconnecting.
  handleDenialOfCommand: () => boolean;
  handleCabinSearch: (targetPlayerId: string) => boolean;
  handleCabinSearchResponse: (confirmed: boolean) => void;

  // Flogging Actions
  handleFloggingRequest: (targetPlayerId: string) => boolean;
  handleFloggingConfirmationResponse: (confirmed: boolean) => void;
  floggingConfirmationPrompt: { hostId: string; hostName: string } | null;
  floggingReveal: Unread<"flogging">;

  // Conversion Actions
  handleStartConversion: () => void;
  handleRespondConversion: (accept: boolean) => void;
  submitConversionAction: (
    action: "PICK_PLAYER" | "ANSWER_QUIZ",
    targetId?: string,
    answer?: string,
  ) => void;

  // Results the player has yet to close
  captainAnnouncement: Unread<"captain">;
  ritualResult: Unread<"ritual">;
  cancelledPicks: Unread<"picks">;
  /** Somebody declined what the player asked for. */
  declined: Unread<"denied">;

  // Reset Game
  handleResetGame: () => boolean;
  handleBackToLobby: () => boolean;

  // Cabin Search State
  cabinSearchPrompt: { searcherId: string; searcherName: string } | null;
  cabinSearchResult: Unread<"search">;
  isCabinSearchPending: boolean;

  // New Cult Cabin Search Actions
  startCabinSearch: () => void;
  claimCabinSearchRole: (
    role: "CAPTAIN" | "NAVIGATOR" | "LIEUTENANT" | "CREW",
  ) => void;
  submitCabinSearchAction: (answer: string) => void;
  cancelCabinSearch: () => boolean;

  // Cult's Guns Stash Actions
  startGunsStash: () => void;
  confirmGunsStashReady: () => void;
  submitGunsStashDistribution: (
    distribution: Record<string, number>,
  ) => boolean;
  submitGunsStashAction: (answer: string) => void;
  cancelGunsStash: () => void;

  // The host calls off a waiting Feed the Kraken, flogging or Off with Tongue
  cancelRemovalRequest: () => boolean;

  // Feed the Kraken Actions
  handleFeedTheKrakenRequest: (targetPlayerId: string) => boolean;
  handleFeedTheKrakenResponse: (confirmed: boolean) => void;
  feedTheKrakenPrompt: { captainId: string; captainName: string } | null;
  feedTheKrakenResult: Unread<"feeding">;
  isFeedTheKrakenPending: boolean;

  // Off with the Tongue Actions
  handleOffWithTongueRequest: (targetPlayerId: string) => boolean;
  handleOffWithTongueResponse: (confirmed: boolean) => void;
  offWithTonguePrompt: { captainId: string; captainName: string } | null;
  isOffWithTonguePending: boolean;

  // Role Selection Actions (for manual mode)
  setRoleDistributionMode: (mode: "automatic" | "manual") => void;
  setRoleCounts: (counts: RoleCounts) => boolean;
  resetRoleCounts: () => void;
  selectRole: (role: Role) => boolean;
  confirmRole: () => boolean;
  cancelRoleSelection: () => void;

  /** The table's time when this page's stopwatch, performance.now(), began. */
  clockStart: number;

  // UI State
  error: string | null;
  setError: (error: string | null) => void;
  view: string;
  importDevState: (json: string) => void;
}

const GameContext = createContext<GameContextValue | null>(null);

export function useGame() {
  const context = useContext(GameContext);
  if (!context) {
    throw new Error("useGame must be used within a GameProvider");
  }
  return context;
}

export function GameProvider({ children }: { children: React.ReactNode }) {
  const { t } = useT("common");

  // --- State ---
  const [error, setError] = useState<string | null>(null);

  // User State
  const [myName, setMyName] = useState<string>(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("kraken_player_name") || "";
    }
    return "";
  });

  const [myPlayerId, setMyPlayerId] = useState<string>(() => {
    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("kraken_player_id");
      if (stored) return stored;
      const newId = `player_${Math.random().toString(36).substr(2, 9)}`;
      localStorage.setItem("kraken_player_id", newId);
      return newId;
    }
    return `player_${Math.random().toString(36).substr(2, 9)}`;
  });

  // Proves this browser's claim to its seat. Unlike the player ID, the server
  // never shares it with other players.
  const mySecretRef = useRef<string>("");
  if (!mySecretRef.current && typeof window !== "undefined") {
    mySecretRef.current =
      localStorage.getItem("kraken_player_secret") ?? crypto.randomUUID();
    localStorage.setItem("kraken_player_secret", mySecretRef.current);
  }

  const [myPhoto, setMyPhoto] = useState<string | null>(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("kraken_player_photo");
    }
    return null;
  });

  // Lobby State
  const [lobby, setLobby] = useState<LobbyState | null>(null);
  const myRole =
    (lobby?.status === "PLAYING" && lobby.assignments?.[myPlayerId]) || null;

  // PartyKit connection
  const [connectionStatus, setConnectionStatus] =
    useState<ConnectionStatus>("disconnected");

  const { clockStart, hearTime } = useTableClock();

  // The lobby this tab is in or connects to
  const [visit, setVisit] = useState(() =>
    typeof window === "undefined" ? null : latestVisit(),
  );
  const currentLobbyCode = visit?.code ?? null;

  // The room the socket is for. It outlives a leave: usePartySocket connects
  // whenever its options change, so a phone that leaves must keep them.
  const [room, setRoom] = useState(currentLobbyCode);
  if (currentLobbyCode && currentLobbyCode !== room) setRoom(currentLobbyCode);

  // Refs for socket handlers (avoid stale closures)
  const visitRef = useRef(visit);
  const myPlayerIdRef = useRef(myPlayerId);
  const myNameRef = useRef(myName);
  const myPhotoRef = useRef(myPhoto);
  const tRef = useRef(t);
  // The player asked for the next connection; the phone does not come back by
  // itself.
  const isAskingRef = useRef(false);
  const seatRef = useRef<Seat>({});

  useEffect(() => {
    myPlayerIdRef.current = myPlayerId;
    myNameRef.current = myName;
    myPhotoRef.current = myPhoto;
    tRef.current = t;
  }, [myPlayerId, myName, myPhoto, t]);

  /** Who the table is told this player is. */
  const introduce = useCallback(
    () => ({
      playerId: myPlayerIdRef.current,
      playerName: myNameRef.current || tRef.current("lobby.newSailor"),
      playerPhoto: myPhotoRef.current,
    }),
    [],
  );

  // The seats that the player has, or has left and may still have.
  const [leaving] = useState(() =>
    createLeaving(() => ({ ...introduce(), secret: mySecretRef.current })),
  );
  useEffect(() => leaving.resume(), [leaving]);

  // Results the player has yet to close
  const picks = lobby?.roleSelectionStatus;
  const unread = useUnread([
    ...(lobby?.results ?? []),
    ...(picks?.cancelledAt && picks.cancellationReason
      ? [
          {
            kind: "picks" as const,
            at: picks.cancelledAt,
            reason: picks.cancellationReason,
          },
        ]
      : []),
  ]);
  const cancelledPicks = unread("picks");
  const captainAnnouncement = unread("captain");
  const ritualResult = unread("ritual");
  const cabinSearchResult = unread("search");
  const floggingReveal = unread("flogging");
  const feedTheKrakenResult = unread("feeding");
  const declined = unread("denied");

  const cabinSearchPrompt = useMemo(() => {
    if (
      lobby?.captainCabinSearchStatus?.state === "PENDING" &&
      lobby?.captainCabinSearchStatus?.targetPlayerId === myPlayerId
    ) {
      const searcher = lobby.players.find(
        (p) => p.id === lobby.captainCabinSearchStatus?.searcherId,
      );
      return {
        searcherId: lobby.captainCabinSearchStatus.searcherId,
        searcherName: searcher?.name || "The Captain",
      };
    }
    return null;
  }, [
    lobby?.captainCabinSearchStatus?.state,
    lobby?.captainCabinSearchStatus?.targetPlayerId,
    lobby?.captainCabinSearchStatus?.searcherId,
    lobby?.players,
    myPlayerId,
  ]);

  const isCabinSearchPending =
    lobby?.captainCabinSearchStatus?.state === "PENDING" &&
    lobby?.captainCabinSearchStatus?.searcherId === myPlayerId;

  // Flogging State
  // Flogging Confirmation is derived from lobby.floggingStatus
  const floggingConfirmationPrompt = useMemo(() => {
    if (
      lobby?.floggingStatus?.state === "PENDING" &&
      lobby?.floggingStatus?.targetPlayerId === myPlayerId
    ) {
      const host = lobby.players.find(
        (p) => p.id === lobby.floggingStatus?.initiatorId,
      );
      return {
        hostId: lobby.floggingStatus.initiatorId,
        hostName: host?.name || "The Captain",
      };
    }
    return null;
  }, [
    lobby?.floggingStatus?.state,
    lobby?.floggingStatus?.targetPlayerId,
    lobby?.floggingStatus?.initiatorId,
    lobby?.players,
    myPlayerId,
  ]);

  const feedTheKrakenPrompt = useMemo(() => {
    if (
      lobby?.feedTheKrakenStatus?.state === "PENDING" &&
      lobby?.feedTheKrakenStatus?.targetPlayerId === myPlayerId
    ) {
      const captain = lobby.players.find(
        (p) => p.id === lobby.feedTheKrakenStatus?.initiatorId,
      );
      return {
        captainId: lobby.feedTheKrakenStatus.initiatorId,
        captainName: captain?.name || "The Captain",
      };
    }
    return null;
  }, [
    lobby?.feedTheKrakenStatus?.state,
    lobby?.feedTheKrakenStatus?.targetPlayerId,
    lobby?.feedTheKrakenStatus?.initiatorId,
    lobby?.players,
    myPlayerId,
  ]);

  const isFeedTheKrakenPending =
    lobby?.feedTheKrakenStatus?.state === "PENDING" &&
    lobby?.feedTheKrakenStatus?.initiatorId === myPlayerId;

  // Off with the Tongue State (Derived)
  const offWithTonguePrompt = useMemo(() => {
    if (
      lobby?.offWithTongueStatus?.state === "PENDING" &&
      lobby?.offWithTongueStatus?.targetPlayerId === myPlayerId
    ) {
      const captain = lobby.players.find(
        (p) => p.id === lobby.offWithTongueStatus?.initiatorId,
      );
      return {
        captainId: lobby.offWithTongueStatus.initiatorId,
        captainName: captain?.name || "The Captain",
      };
    }
    return null;
  }, [
    lobby?.offWithTongueStatus?.state,
    lobby?.offWithTongueStatus?.targetPlayerId,
    lobby?.offWithTongueStatus?.initiatorId,
    lobby?.players,
    myPlayerId,
  ]);

  const isOffWithTonguePending =
    lobby?.offWithTongueStatus?.state === "PENDING" &&
    lobby?.offWithTongueStatus?.initiatorId === myPlayerId;

  const disconnectFromLobby = useCallback((byPlayer: boolean) => {
    if (visitRef.current) endVisit(visitRef.current, byPlayer);
    visitRef.current = null;
    seatRef.current = {};
    setVisit(null);
    setConnectionStatus("disconnected");
    setLobby(null);
  }, []);

  /** Goes home without the lobby, and says so there if the host did it. */
  const loseSeat = useCallback(
    (removed: boolean) => {
      disconnectFromLobby(false);
      const [, lng, page] = window.location.pathname.split("/");
      // The player is on their way to another lobby.
      if (page === "identify" || page === "join") return;
      setError(null);
      if (removed)
        localStorage.setItem(
          "kraken_kick_message",
          tRef.current("errors.youWereKicked"),
        );
      // These go home by themselves, and the message is read there.
      if (page === "lobby" || page === "game") return;
      window.location.href = `/${lng === "fi" ? "fi" : "en"}/`;
    },
    [disconnectFromLobby],
  );

  // --- Message Handler (uses refs to avoid stale closures) ---
  const handleSocketMessage = useCallback(
    (event: MessageEvent) => {
      const visit = visitRef.current;
      if (!visit) return;
      try {
        const data = JSON.parse(event.data);
        switch (data.type) {
          case "STATE_UPDATE": {
            const { context: table, value } = data.snapshot;
            hearTime(data.time);
            // A late word from another lobby, or a room without one.
            if (table.code !== visit.code) break;
            const seat = readSeat(
              seatRef.current,
              table,
              myPlayerIdRef.current,
            );
            if (seat === "removed" || seat === "left")
              loseSeat(seat === "removed");
            if (seat !== "seated") break;
            seatRef.current = { taken: true };
            const me = introduce();
            const mine = table.players.find(
              (p: Player) => p.id === me.playerId,
            );
            if (request(visit)) leaving.arrive(visit.code);
            settle(mine, me, "playing" in value, visit);
            setLobby({
              ...table,
              status: "playing" in value ? "PLAYING" : "WAITING",
              roleCounts:
                table.roleCounts ??
                getDefaultRoleCountsForPlayerCount(table.players.length),
            });
            break;
          }
          case "ERROR":
            // The table keeps this one, and the phone shows it from there.
            if (data.isKept) break;
            if (data.joinRejected) disconnectFromLobby(false);
            setError(messageText(data.message, tRef.current));
            break;
        }
      } catch (error) {
        console.error("Error parsing message:", error);
      }
    },
    [disconnectFromLobby, hearTime, introduce, leaving, loseSeat],
  );

  /** Creates or joins the lobby on a socket that is open. */
  const greet = useCallback(
    (opened: PartySocket) => {
      if (!visitRef.current) {
        opened.close();
        return;
      }
      const joining = isAskingRef.current;
      isAskingRef.current = false;
      setConnectionStatus("connected");
      ask(
        opened,
        introduce(),
        {
          secret: mySecretRef.current,
          // Only its player can bring a removed player back.
          returning: !joining,
        },
        visitRef.current,
      );
      seatRef.current = { ...seatRef.current, joining };
    },
    [introduce],
  );

  // --- usePartySocket Hook (handles auto-reconnect) ---
  const socket = usePartySocket({
    ...server(),
    room: room ?? "none",
    startClosed: !room,

    onOpen: () => greet(socket),

    onMessage: handleSocketMessage,

    onClose() {
      console.log("Socket disconnected");
      setConnectionStatus("disconnected");
    },

    onError(event) {
      console.error("Socket error:", event);
      setConnectionStatus("error");
    },
  });

  // usePartySocket listens to a new socket only after the next render. One
  // that opened before that never calls onOpen, so it is greeted here.
  useEffect(() => {
    if (socket.readyState === WebSocket.OPEN) greet(socket);
  }, [socket, greet]);

  // A phone without a lobby closes its socket. usePartySocket connects to a
  // new room by itself, but coming back to the same one changes no option.
  const leftRoomRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentLobbyCode) {
      leftRoomRef.current = room;
      socket.close();
    } else {
      if (leftRoomRef.current === currentLobbyCode) socket.reconnect();
      leftRoomRef.current = null;
    }
  }, [currentLobbyCode, room, socket]);

  // --- Actions ---

  const sendMessage = useCallback(
    (message: MessagePayload) => send(socket, message),
    [socket],
  );

  const handlers = useGameHandlers({
    sendMessage,
    myPlayerId,
    cabinSearchPrompt,
    floggingConfirmationPrompt,
    feedTheKrakenPrompt,
    offWithTonguePrompt,
  });

  const connectToLobby = (
    lobbyCode: string,
    request: Request = "JOIN_LOBBY",
  ) => {
    leaving.go(lobbyCode);
    isAskingRef.current = true;
    seatRef.current = { joining: true };
    visitRef.current = startVisit(lobbyCode, request);
    setVisit(visitRef.current);
    setLobby(null);
    setConnectionStatus("connecting");
    // The usePartySocket hook connects to a new lobby by itself. A phone that
    // is already connected to this one asks on the socket it has.
    if (lobbyCode === currentLobbyCode && socket.readyState === WebSocket.OPEN)
      greet(socket);
  };

  // Note: Auto-reconnect is now handled by usePartySocket hook.
  // The lobby code is restored from localStorage in the currentLobbyCode state initializer.

  // Lets the listener below read the latest status without re-binding
  const connectionStatusRef = useRef(connectionStatus);
  useEffect(() => {
    connectionStatusRef.current = connectionStatus;
  }, [connectionStatus]);

  // Prevent accidental navigation (refresh, close tab, back to other site).
  // A phone that goes home has given up its seat, so its player is not asked.
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (
        seatRef.current.taken &&
        connectionStatusRef.current === "connected"
      ) {
        e.preventDefault();
        e.returnValue = ""; // Required for Chrome
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  const rememberProfile = (name: string, photoUrl: string | null) => {
    setMyName(name);
    setMyPhoto(photoUrl);
    myNameRef.current = name;
    myPhotoRef.current = photoUrl;
    localStorage.setItem("kraken_player_name", name);
    if (photoUrl) localStorage.setItem("kraken_player_photo", photoUrl);
    else localStorage.removeItem("kraken_player_photo");
  };

  const updateMyProfile = (name: string, photoUrl: string | null) => {
    const sent = sendMessage({
      type: "UPDATE_PROFILE",
      playerId: myPlayerId,
      name,
      photoUrl,
    });
    // Outside a lobby the profile is this phone's alone.
    if (lobby && !sent) return false;
    rememberProfile(name, photoUrl);
    return true;
  };

  const createLobby = (name = myName, photoUrl = myPhoto) => {
    rememberProfile(name, photoUrl);
    if (name === t("lobby.newSailor")) myNameRef.current = t("lobby.host");
    connectToLobby(
      Math.random()
        .toString(36)
        .slice(2, 2 + CODE_LENGTH)
        .padEnd(CODE_LENGTH, "0")
        .toUpperCase(),
      "CREATE_LOBBY",
    );
    setError(null);
  };

  const joinLobby = (
    codeEntered: string,
    name = myName,
    photoUrl = myPhoto,
  ) => {
    if (codeEntered.length !== CODE_LENGTH) {
      setError(t("errors.invalidCode"));
      return;
    }
    rememberProfile(name, photoUrl);
    connectToLobby(codeEntered.toUpperCase());
    setError(null);
  };

  const leaveLobby = () => {
    const sent = sendMessage({ type: "LEAVE_LOBBY", playerId: myPlayerId });
    if (sent) {
      if (visit) leaving.start(visit.code);
      disconnectFromLobby(true);
      setError(null);
    }
    return sent;
  };

  const cancelConnecting = () => {
    if (visit && takeBack(socket, visit)) leaving.start(visit.code);
    disconnectFromLobby(true);
    setError(null);
  };

  const startGame = () => {
    if (!lobby) return;
    if (lobby.players.length < MIN_PLAYERS) {
      setError(t("lobby.minPlayers", { min: MIN_PLAYERS }));
      return;
    }
    if (
      !lobby.roleCounts ||
      !isValidRoleCounts(lobby.roleCounts, lobby.players.length)
    ) {
      setError(t("lobby.invalidRoleCounts"));
      return;
    }
    sendMessage({ type: "START_GAME", playerId: myPlayerId });
  };

  const addBotPlayer = () => sendMessage({ type: "ADD_BOT" });

  const kickPlayer = useCallback(
    (targetPlayerId: string) =>
      sendMessage({
        type: "KICK_PLAYER",
        playerId: myPlayerId,
        targetPlayerId,
      }),
    [sendMessage, myPlayerId],
  );

  const importDevState = useCallback((json: string) => {
    if (!debugTools()) return;

    try {
      const anonymizedState: AnonymizedGameState = JSON.parse(json);
      const rehydrated = rehydrateGameState(anonymizedState);
      if (rehydrated) {
        setLobby(rehydrated);
        // Set current player to "dev_player_1" to correspond with the first player in rehydrated state
        setMyPlayerId("dev_player_1");
        setMyName("Dev Player 1");
        setError(null);
      }
    } catch (err) {
      console.error("Failed to import dev state:", err);
      setError("Invalid JSON format for game state import");
    }
  }, []);

  return (
    <GameContext.Provider
      value={{
        ...handlers,
        myPlayerId,
        myName,
        myPhoto,
        updateMyProfile,
        lobby,
        myRole,
        connectionStatus,
        isConnecting: currentLobbyCode !== null,
        connectToLobby,
        createLobby,
        joinLobby,
        leaveLobby,
        cancelConnecting,
        startGame,
        addBotPlayer,
        kickPlayer,

        cabinSearchPrompt,
        cabinSearchResult,
        isCabinSearchPending,

        captainAnnouncement,
        ritualResult,
        cancelledPicks,
        declined,

        floggingConfirmationPrompt,
        floggingReveal,

        feedTheKrakenPrompt,
        feedTheKrakenResult,
        isFeedTheKrakenPending,

        offWithTonguePrompt,
        isOffWithTonguePending,

        clockStart,
        error,
        setError,
        view: "", // Placeholder
        importDevState,
      }}
    >
      {children}
    </GameContext.Provider>
  );
}
