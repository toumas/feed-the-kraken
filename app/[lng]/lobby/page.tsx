"use client";

import { useEffect, useMemo, useState } from "react";
import { debugTools } from "@/app/utils/debug-tools";
import { DevStateImporter } from "../../components/DevStateImporter";
import { FeedbackModal } from "../../components/FeedbackModal";
import { InlineError } from "../../components/InlineError";
import { LobbyView } from "../../components/LobbyView";
import { useGame } from "../../context/GameContext";
import { useLocalizedRouter } from "../../hooks/useLocalizedRouter";
import { useT } from "../../i18n/client";
import { anonymizeGameState } from "../../utils/anonymize-game-state";
import { messageText } from "../../utils/message-text";

export default function LobbyPage() {
  const router = useLocalizedRouter();
  const {
    lobby,
    myPlayerId,
    updateMyProfile,
    leaveLobby,
    startGame,
    addBotPlayer,
    kickPlayer,
    setRoleDistributionMode,
    setRoleCounts,
    resetRoleCounts,
    connectionStatus,
    error,
    setError,
  } = useGame();
  const { t } = useT("common");

  const [cancellationMessage, setCancellationMessage] = useState<string | null>(
    null,
  );
  const [isLeaving, setIsLeaving] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);

  useEffect(() => {
    // If game starts, go to appropriate page based on mode
    if (lobby?.status === "PLAYING") {
      router.push("/game");
    }
  }, [lobby?.status, router]);

  // Clear captain announcement dismissal when back in lobby so it shows again for next game
  useEffect(() => {
    if (typeof window !== "undefined") {
      localStorage.removeItem("kraken_captain_announcement_dismissed");
    }
  }, []);

  // Show cancellation message when role selection is cancelled
  useEffect(() => {
    if (
      lobby?.roleSelectionStatus?.state === "CANCELLED" &&
      lobby.roleSelectionStatus.cancellationReason
    ) {
      setCancellationMessage(lobby.roleSelectionStatus.cancellationReason);
    }
  }, [lobby?.roleSelectionStatus]);

  const anonymizedGameState = useMemo(() => {
    if (!lobby) return null;
    return anonymizeGameState(lobby);
  }, [lobby]);

  const handleLeave = () => {
    setIsLeaving(true);
    leaveLobby();
    router.push("/");
  };

  // Show nothing while leaving to prevent flash of loading state
  if (isLeaving) return null;

  if (!lobby) {
    // If not connected yet or lost connection, show loading or redirect
    // Ideally we wait a bit for connection
    if (connectionStatus === "disconnected") {
      // Maybe redirect home if truly disconnected and no attempt to connect?
      // But GameContext tries to reconnect on mount.
      // Let's show loading state.
    }

    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-100 font-sans">
        <div className="flex flex-col items-center space-y-4">
          {error ? (
            <InlineError
              message={error}
              onDismiss={() => {
                setError(null);
                router.push("/");
              }}
            />
          ) : (
            <>
              <div className="w-16 h-16 border-4 border-cyan-600 border-t-transparent rounded-full animate-spin" />
              <p className="text-slate-400">{t("lobby.connecting")}</p>
              <p className="text-sm text-slate-500">
                {t("lobby.connectionStatus")}: {connectionStatus}
              </p>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              setError(null);
              router.push("/");
            }}
            className="mt-4 text-sm text-red-400 hover:text-red-300 underline"
          >
            {t("actions.cancel")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans selection:bg-cyan-900 flex flex-col">
      {/* Background Texture Ambient */}
      <div className="fixed inset-0 bg-[radial-gradient(ellipse_at_top_right,var(--tw-gradient-stops))] from-slate-900 via-slate-950 to-black pointer-events-none" />
      <div className="fixed inset-0 opacity-20 bg-[url('https://www.transparenttextures.com/patterns/cubes.png')] pointer-events-none mix-blend-overlay" />

      <main className="relative z-10 max-w-md mx-auto w-full flex-1 flex flex-col p-4">
        {/* Cancellation Message */}
        {cancellationMessage && (
          <div className="mb-4">
            <InlineError
              message={messageText(cancellationMessage, t)}
              onDismiss={() => setCancellationMessage(null)}
            />
          </div>
        )}
        <LobbyView
          lobby={lobby}
          myPlayerId={myPlayerId}
          onUpdateProfile={updateMyProfile}
          onLeave={handleLeave}
          onStart={startGame}
          onAddBot={addBotPlayer}
          onKickPlayer={kickPlayer}
          onSetRoleDistributionMode={setRoleDistributionMode}
          onSetRoleCounts={setRoleCounts}
          onResetRoleCounts={resetRoleCounts}
          onOpenFeedback={() => setShowFeedback(true)}
          connectionStatus={connectionStatus}
        />
      </main>
      <FeedbackModal
        isOpen={showFeedback}
        onClose={() => setShowFeedback(false)}
        anonymizedGameState={anonymizedGameState}
      />
      {debugTools() && <DevStateImporter />}
    </div>
  );
}
