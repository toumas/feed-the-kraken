"use client";

import { Skull } from "lucide-react";
import { useEffect, useState } from "react";
import { useGame } from "../../context/GameContext";
import { useT } from "../../i18n/client";
import { GameHeader } from "../GameHeader";
import { InlineError } from "../InlineError";
import { PlayerSelectionList } from "../PlayerSelectionList";
import { WaitingOverlay } from "../WaitingOverlay";

export function FeedTheKrakenView({ onDismiss }: { onDismiss: () => void }) {
  const {
    lobby,
    myPlayerId,
    handleFeedTheKrakenRequest,
    isFeedTheKrakenPending,
    feedTheKrakenResult,
    error,
    setError,
    cancelRemovalRequest,
  } = useGame();
  const { t } = useT("common");
  const [isPending, setIsPending] = useState(false);

  // Clear pending state if error occurs (e.g., denial)
  useEffect(() => {
    if (error && isPending) {
      setIsPending(false);
    }
  }, [error, isPending]);

  // Handle result or not in game
  useEffect(() => {
    if (feedTheKrakenResult) {
      onDismiss();
    }
  }, [feedTheKrakenResult, onDismiss]);

  // Sync pending state with context
  useEffect(() => {
    setIsPending(isFeedTheKrakenPending);
  }, [isFeedTheKrakenPending]);

  if (!lobby) {
    return (
      <div className="min-h-screen flex items-center justify-center text-slate-400">
        {t("game.loading")}
      </div>
    );
  }

  const handlePlayerSelect = (targetId: string) => {
    if (error) {
      setError(null);
    }
    handleFeedTheKrakenRequest(targetId);
    setIsPending(true);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans selection:bg-cyan-900 flex flex-col">
      {/* Background Texture Ambient */}
      <div className="fixed inset-0 bg-[radial-gradient(ellipse_at_top_right,var(--tw-gradient-stops))] from-slate-900 via-slate-950 to-black pointer-events-none" />
      <div className="fixed inset-0 opacity-20 bg-[url('https://www.transparenttextures.com/patterns/cubes.png')] pointer-events-none mix-blend-overlay" />

      <main className="relative z-10 max-w-md mx-auto w-full flex-1 flex flex-col">
        <GameHeader
          title={t("feedTheKraken.title")}
          icon={<Skull className="w-5 h-5 text-red-500" />}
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
            >
              <PlayerSelectionList.Content
                disabledLabel={t("game.eliminated")}
              />
              <PlayerSelectionList.Actions>
                <PlayerSelectionList.Submit onSubmit={handlePlayerSelect}>
                  {t("feedTheKraken.submit")}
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
            title={t("feedTheKraken.waitingConfirmation")}
            description={t("feedTheKraken.waitingConfirmationDesc")}
            spinner="border-red-500"
            cancelLabel={t("actions.cancelRequest")}
            onCancel={() => {
              cancelRemovalRequest();
              onDismiss();
            }}
          />
        )}
      </main>
    </div>
  );
}
