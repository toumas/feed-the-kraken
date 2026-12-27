"use client";

import { useMemo, useState } from "react";
import { debugTools } from "@/app/utils/debug-tools";
import { ConnectingView } from "../../components/ConnectingView";
import { DevStateImporter } from "../../components/DevStateImporter";
import { FeedbackModal } from "../../components/FeedbackModal";
import { InlineError } from "../../components/InlineError";
import { LobbyView } from "../../components/LobbyView";
import { Notices } from "../../components/Notices";
import { useGame } from "../../context/GameContext";
import { useLobbyPage } from "../../hooks/useLobbyPage";
import { useT } from "../../i18n/client";
import { anonymizeGameState } from "../../utils/anonymize-game-state";
import { messageText } from "../../utils/message-text";

export default function LobbyPage() {
  const isHere = useLobbyPage("/lobby");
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
    cancelledPicks,
  } = useGame();
  const { t } = useT("common");

  const [showFeedback, setShowFeedback] = useState(false);

  const anonymizedGameState = useMemo(() => {
    if (!lobby) return null;
    return anonymizeGameState(lobby);
  }, [lobby]);

  if (!lobby)
    return isHere ? <ConnectingView title={t("lobby.connecting")} /> : null;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans selection:bg-cyan-900 flex flex-col">
      {/* Background Texture Ambient */}
      <div className="fixed inset-0 bg-[radial-gradient(ellipse_at_top_right,var(--tw-gradient-stops))] from-slate-900 via-slate-950 to-black pointer-events-none" />
      <div className="fixed inset-0 opacity-20 bg-[url('https://www.transparenttextures.com/patterns/cubes.png')] pointer-events-none mix-blend-overlay" />

      <main className="relative z-10 max-w-md mx-auto w-full flex-1 flex flex-col p-4">
        <Notices className="mb-4" />
        {/* Cancellation Message */}
        {cancelledPicks && (
          <div className="mb-4">
            <InlineError
              message={messageText(cancelledPicks.reason, t)}
              onDismiss={cancelledPicks.close}
            />
          </div>
        )}
        <LobbyView
          lobby={lobby}
          myPlayerId={myPlayerId}
          onUpdateProfile={updateMyProfile}
          onLeave={leaveLobby}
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
