"use client";

import { Scissors } from "lucide-react";
import { useEffect } from "react";
import { useGame } from "../../context/GameContext";
import { useT } from "../../i18n/client";
import { openRequest } from "../../utils/voyage-actions";
import { GameHeader } from "../GameHeader";
import { InlineError } from "../InlineError";
import { PlayerSelectionList } from "../PlayerSelectionList";
import { WaitingOverlay } from "../WaitingOverlay";

export function OffWithTongueView({ onDismiss }: { onDismiss: () => void }) {
  const {
    lobby,
    myPlayerId,
    handleOffWithTongueRequest,
    cancelRemovalRequest,
    error,
    setError,
  } = useGame();
  const { t } = useT("common");
  const isPending = lobby?.offWithTongueStatus?.state === "PENDING";

  // Dismiss when action is completed successfully
  useEffect(() => {
    if (lobby?.offWithTongueStatus?.state === "COMPLETED") {
      onDismiss();
    }
  }, [lobby?.offWithTongueStatus?.state, onDismiss]);

  if (!lobby) {
    return (
      <div className="min-h-screen flex items-center justify-center text-slate-400">
        {t("game.loading")}
      </div>
    );
  }

  const handlePlayerSelect = (targetId: string) => {
    if (handleOffWithTongueRequest(targetId)) setError(null);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans selection:bg-cyan-900 flex flex-col">
      {/* Background Texture Ambient */}
      <div className="fixed inset-0 bg-[radial-gradient(ellipse_at_top_right,var(--tw-gradient-stops))] from-slate-900 via-slate-950 to-black pointer-events-none" />
      <div className="fixed inset-0 opacity-20 bg-[url('https://www.transparenttextures.com/patterns/cubes.png')] pointer-events-none mix-blend-overlay" />

      <main className="relative z-10 max-w-md mx-auto w-full flex-1 flex flex-col">
        <GameHeader
          title={t("offWithTongue.title")}
          icon={<Scissors className="w-5 h-5 text-amber-500" />}
        />

        {/* Error Toast */}
        {error && (
          <div className="mx-6 mt-4">
            <InlineError message={error} onDismiss={() => setError(null)} />
          </div>
        )}

        <div className="flex-1 p-6 flex flex-col">
          <div className="flex-1 flex flex-col h-full">
            <PlayerSelectionList.Root
              players={lobby.players}
              myPlayerId={myPlayerId}
              isPlayerDisabled={(player) => player.hasTongue === false}
              isBusy={openRequest(lobby) !== undefined}
            >
              <PlayerSelectionList.Content
                disabledLabel={t("offWithTongue.alreadySilenced")}
              />
              <PlayerSelectionList.Actions>
                <PlayerSelectionList.Submit onSubmit={handlePlayerSelect}>
                  {t("offWithTongue.silenceSailor")}
                </PlayerSelectionList.Submit>
                <PlayerSelectionList.Cancel onCancel={onDismiss}>
                  {t("actions.cancel")}
                </PlayerSelectionList.Cancel>
              </PlayerSelectionList.Actions>
            </PlayerSelectionList.Root>
          </div>
        </div>

        {isPending && (
          <WaitingOverlay
            title={t("offWithTongue.waitingConfirmation")}
            description={t("offWithTongue.waitingConfirmationDesc")}
            target={lobby.players.find(
              (p) => p.id === lobby.offWithTongueStatus?.targetPlayerId,
            )}
            spinner="border-amber-500"
            cancelLabel={t("actions.cancelRequest")}
            onCancel={() => {
              if (cancelRemovalRequest()) onDismiss();
            }}
          />
        )}
      </main>
    </div>
  );
}
