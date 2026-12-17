"use client";

import {
  AlertCircle,
  CheckCircle,
  Clock,
  Eye,
  Frown,
  Minus,
  Plus,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { QUIZ_DURATION_MS } from "@/party/machine/constants";
import { useGame } from "../../context/GameContext";
import { QUIZ_QUESTIONS } from "../../data/quiz";
import { useT } from "../../i18n/client";
import { Avatar } from "../Avatar";
import { FeedbackCard } from "../FeedbackCard";
import { Quiz } from "../Quiz";
import { ReadyCheckModal } from "../ReadyCheckModal";

export function CultGunsStashView({ onDismiss }: { onDismiss: () => void }) {
  const {
    lobby,
    myRole,
    myPlayerId,
    confirmGunsStashReady,
    submitGunsStashDistribution,
    submitGunsStashAction,
    cancelGunsStash,
  } = useGame();
  const { t } = useT("common");

  const [timeLeft, setTimeLeft] = useState(QUIZ_DURATION_MS / 1000);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      setError(null);
    };
  }, []);

  const gunsStashStatus = lobby?.gunsStashStatus;
  const isCultLeader = myRole === "CULT_LEADER";
  const saved = gunsStashStatus?.distribution;
  // The allocation this screen last sent, until the server echoes it. Each
  // tap builds on it, so quick taps made before the server answers all count
  // and a late echo of an earlier tap does not undo a later one.
  const [sent, setSent] = useState<Record<string, number> | null>(null);
  const distribution = sent ?? saved ?? {};
  const savedKey = JSON.stringify(saved ?? {});
  useEffect(() => {
    if (sent && JSON.stringify(sent) === savedKey) setSent(null);
  }, [sent, savedKey]);
  // Drop it if the server never confirms, e.g. when the ritual ended first.
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => setSent(null), 3000);
    return () => clearTimeout(timer);
  }, [sent]);
  const allocate = (next: Record<string, number>) => {
    setSent(next);
    submitGunsStashDistribution(next);
  };
  const selectedAnswer = gunsStashStatus?.playerAnswers?.[myPlayerId] ?? null;

  // Timer Logic
  useEffect(() => {
    if (gunsStashStatus?.state === "DISTRIBUTION" && gunsStashStatus.endTime) {
      const endTime = gunsStashStatus.endTime;
      const interval = setInterval(() => {
        const remaining = Math.max(0, Math.ceil((endTime - Date.now()) / 1000));
        setTimeLeft(remaining);
      }, 1000);
      return () => clearInterval(interval);
    }
  }, [gunsStashStatus?.state, gunsStashStatus?.endTime]);

  if (!gunsStashStatus) return null;

  // --- WAITING FOR PLAYERS PHASE ---
  if (gunsStashStatus.state === "WAITING_FOR_PLAYERS") {
    const isReady = gunsStashStatus.readyPlayers.includes(myPlayerId);
    // Calculate progress for Cult Leader
    const activePlayers = lobby?.players.filter((p) => !p.isEliminated) || [];

    // Sort active players to show myself first, then others
    const sortedPlayers = [...activePlayers].sort((a, b) => {
      if (a.id === myPlayerId) return -1;
      if (b.id === myPlayerId) return 1;
      return a.name.localeCompare(b.name);
    });

    const allReady = sortedPlayers.every((p) =>
      gunsStashStatus.readyPlayers.includes(p.id),
    );

    return (
      <ReadyCheckModal.Root
        readyLabel={t("roleSelection.ready")}
        pendingLabel={t("roleSelection.pending")}
      >
        <ReadyCheckModal.Header title={t("cultGunsStash.title")} />
        <ReadyCheckModal.Description>
          {t("cultGunsStash.waitingDescription")}
        </ReadyCheckModal.Description>

        <ReadyCheckModal.PlayerList>
          {sortedPlayers.map((p) => (
            <ReadyCheckModal.PlayerItem
              key={p.id}
              player={p}
              pendingLabel={
                p.isOnline === false ? t("game.offline") : undefined
              }
              isReady={gunsStashStatus.readyPlayers.includes(p.id)}
            />
          ))}
        </ReadyCheckModal.PlayerList>

        {isReady && !allReady && (
          <ReadyCheckModal.WaitingText>
            {t("game.waitingForOthers")}
          </ReadyCheckModal.WaitingText>
        )}

        <ReadyCheckModal.Actions>
          {error && (
            <div className="p-3 bg-red-950/90 border border-red-500/50 text-red-200 rounded-lg flex items-start animate-in slide-in-from-top-2">
              <AlertCircle className="w-5 h-5 mr-2 shrink-0 text-red-500 mt-0.5" />
              <p className="text-sm">{error}</p>
              <button
                onClick={() => setError(null)}
                type="button"
                className="ml-auto"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <ReadyCheckModal.ActionButtons>
            <ReadyCheckModal.CancelButton onClick={cancelGunsStash}>
              {t("actions.cancel")}
            </ReadyCheckModal.CancelButton>
            <ReadyCheckModal.ReadyButton
              onClick={() => {
                if (isReady) {
                  setError("You are already ready.");
                  return;
                }
                confirmGunsStashReady();
              }}
              isReady={isReady}
              readyLabel={t("actions.accepted")}
              notReadyLabel={t("cultGunsStash.imReady")}
            />
          </ReadyCheckModal.ActionButtons>
        </ReadyCheckModal.Actions>
      </ReadyCheckModal.Root>
    );
  }

  // --- DISTRIBUTION PHASE ---
  if (gunsStashStatus.state === "DISTRIBUTION") {
    if (!isCultLeader) {
      const questionIndex = gunsStashStatus.playerQuestions?.[myPlayerId];
      if (questionIndex === undefined) return null;

      const question = QUIZ_QUESTIONS[questionIndex];

      return (
        <div className="flex flex-col min-h-screen bg-slate-950 items-center justify-center p-6">
          <div className="max-w-md w-full space-y-6">
            {/* Header */}
            <div className="flex items-center justify-between">
              <h1 className="text-xl font-bold text-amber-500 uppercase tracking-wider flex items-center gap-2">
                <Eye className="w-6 h-6" />
                {t("cultGunsStash.title")}
              </h1>
              <div className="flex items-center gap-2 text-2xl font-mono font-bold text-white bg-slate-900 px-4 py-2 rounded-lg border border-slate-800">
                <Clock className="w-5 h-5 text-slate-400" />
                <span
                  className={timeLeft <= 10 ? "text-red-500 animate-pulse" : ""}
                >
                  {Math.floor(timeLeft / 60)}:
                  {String(timeLeft % 60).padStart(2, "0")}
                </span>
              </div>
            </div>

            <Quiz.Root
              selectedAnswerId={selectedAnswer}
              onSelect={(optionId) => {
                submitGunsStashAction(optionId);
              }}
            >
              <Quiz.Header
                title={t("conversion.proveWorth")}
                description={t("conversion.proveWorthDesc")}
              />
              <Quiz.Question text={t(question.question)} />
              <Quiz.OptionsList
                options={question.options.map((opt) => ({
                  ...opt,
                  text: t(opt.text),
                }))}
              />
            </Quiz.Root>
          </div>
        </div>
      );
    }

    // Cult Leader View
    const activePlayers = lobby?.players.filter((p) => !p.isEliminated) || [];
    const usedGuns = Object.values(distribution).reduce(
      (sum, count) => sum + count,
      0,
    );
    const valid = usedGuns === 3;

    return (
      <div className="flex flex-col min-h-screen bg-slate-950 text-slate-100 items-center justify-center p-6">
        <div className="max-w-md w-full mx-auto space-y-6">
          {/* Header */}
          <div className="flex items-center justify-between">
            <h1 className="text-xl font-bold text-amber-500 uppercase tracking-wider flex items-center gap-2">
              <Eye className="w-6 h-6" />
              {t("cultGunsStash.title")}
            </h1>
            <div className="flex items-center gap-2 text-2xl font-mono font-bold text-white bg-slate-900 px-4 py-2 rounded-lg border border-slate-800">
              <Clock className="w-5 h-5 text-slate-400" />
              <span
                className={timeLeft <= 10 ? "text-red-500 animate-pulse" : ""}
              >
                {Math.floor(timeLeft / 60)}:
                {String(timeLeft % 60).padStart(2, "0")}
              </span>
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-4">
            <div className="flex justify-between items-center px-2">
              <p className="text-sm text-slate-400">
                {t("cultGunsStash.distributeTitle")}
              </p>
              <span
                className={`font-mono font-bold ${valid ? "text-green-400" : "text-slate-400"}`}
              >
                {t("cultGunsStash.usedCount", { count: usedGuns })}
              </span>
            </div>

            <div className="space-y-2">
              {activePlayers.map((player) => {
                const count = distribution[player.id] || 0;
                return (
                  <div
                    key={player.id}
                    className={`flex items-center justify-between p-3 rounded-xl border ${count > 0 ? "bg-amber-950/30 border-amber-800" : "bg-slate-800/50 border-slate-700"}`}
                  >
                    <div className="flex items-center gap-3">
                      <Avatar
                        url={player.photoUrl}
                        size="sm"
                        className="w-10 h-10"
                      />
                      <div>
                        <span className="font-medium">{player.name}</span>
                        {player.isOnline === false && (
                          <p className="text-xs text-slate-400">
                            {t("game.offline")}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          const newCount = Math.max(0, count - 1);
                          allocate({
                            ...distribution,
                            [player.id]: newCount,
                          });
                        }}
                        disabled={count === 0}
                        className="w-8 h-8 flex items-center justify-center rounded-full bg-slate-800 text-slate-300 disabled:opacity-30 active:bg-slate-700"
                      >
                        <Minus className="w-4 h-4" />
                      </button>

                      <span className="w-4 text-center font-bold text-lg">
                        {count}
                      </span>

                      <button
                        type="button"
                        onClick={() => {
                          if (usedGuns < 3) {
                            allocate({
                              ...distribution,
                              [player.id]: count + 1,
                            });
                          }
                        }}
                        disabled={usedGuns >= 3}
                        className="w-8 h-8 flex items-center justify-center rounded-full bg-amber-700 text-white disabled:opacity-30 disabled:bg-slate-800 active:bg-amber-600"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="pt-4 text-center border-t border-slate-800">
              <p className="text-sm font-bold text-slate-500">
                {3 - usedGuns === 0
                  ? t("cultGunsStash.distComplete")
                  : t("cultGunsStash.distMore", { count: 3 - usedGuns })}
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // --- COMPLETED PHASE ---
  if (gunsStashStatus.state === "COMPLETED") {
    const isCorrect =
      gunsStashStatus.results?.correctAnswers.includes(myPlayerId) || false;

    const recipients = Object.entries(gunsStashStatus.distribution || {})
      .filter(([_, count]) => count > 0)
      .map(([playerId, count]) => {
        const player = lobby?.players.find((p) => p.id === playerId);
        return { player, count };
      })
      .filter(
        (item): item is { player: (typeof lobby.players)[0]; count: number } =>
          !!item.player,
      );

    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-6 animate-in fade-in duration-1000">
        <div className="max-w-md w-full space-y-8">
          <div className="text-center space-y-4">
            <h1 className="text-3xl font-black text-white uppercase tracking-wider">
              {t("conversion.ritualComplete")}
            </h1>
          </div>

          {/* Info Card: Public Guns Distribution Summary */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center gap-2 px-2 border-b border-slate-800 pb-3">
              <span className="text-xl">🔫</span>
              <h2 className="text-lg font-bold text-white uppercase tracking-tight">
                {t("cultGunsStash.gunsDistribution")}
              </h2>
            </div>

            {recipients.length > 0 ? (
              <div className="space-y-3">
                {recipients.map(({ player, count }) => (
                  <div
                    key={player.id}
                    className="flex items-center justify-between p-3 rounded-xl bg-slate-800/50 border border-slate-700/50 group hover:border-amber-500/30 transition-colors"
                  >
                    <div className="flex items-center gap-3">
                      <Avatar
                        url={player.photoUrl}
                        size="sm"
                        className="w-10 h-10 border border-slate-700"
                      />
                      <span className="font-bold text-slate-100">
                        {player.name}
                      </span>
                    </div>
                    <div className="bg-amber-950/40 px-3 py-1 rounded-full border border-amber-900/50">
                      <span className="text-amber-500 font-black font-mono">
                        {t("cultGunsStash.playerReceivedGuns", { count })}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-8 text-center space-y-3">
                <Frown className="w-12 h-12 text-slate-700 mx-auto" />
                <p className="text-slate-400 italic">
                  {t("cultGunsStash.nobodyReceivedGuns")}
                </p>
              </div>
            )}
          </div>

          {/* Quiz Result for Non-Leaders */}
          {!isCultLeader && (
            <FeedbackCard.Root variant={isCorrect ? "success" : "error"}>
              <FeedbackCard.Icon icon={isCorrect ? CheckCircle : XCircle} />
              <FeedbackCard.Title>
                {isCorrect
                  ? t("conversion.correctAnswer")
                  : t("conversion.wrongAnswer")}
              </FeedbackCard.Title>
              <FeedbackCard.Description>
                {isCorrect
                  ? t("conversion.correctDesc")
                  : t("conversion.wrongDesc")}
              </FeedbackCard.Description>
            </FeedbackCard.Root>
          )}

          <button
            type="button"
            onClick={onDismiss}
            className="block w-full py-4 bg-slate-900 hover:bg-slate-800 text-center text-slate-400 hover:text-white rounded-xl font-bold transition-all border border-slate-800 hover:border-slate-700"
          >
            {t("conversion.returnToShip")}
          </button>
        </div>
      </div>
    );
  }

  return null;
}
