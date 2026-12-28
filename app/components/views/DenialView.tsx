"use client";

import { AlertTriangle } from "lucide-react";
import { useGame } from "../../context/GameContext";
import { useRefusal } from "../../hooks/useRefusal";
import { useT } from "../../i18n/client";
import { openRequest } from "../../utils/voyage-actions";
import { GameHeader } from "../GameHeader";
import { InlineError } from "../InlineError";
import { Notices } from "../Notices";

interface DenialViewProps {
  onDismiss: () => void;
}

export function DenialView({ onDismiss }: DenialViewProps) {
  const { handleDenialOfCommand, lobby } = useGame();
  const { t } = useT("common");

  // The table takes it only once no request is open. The page closes this
  // screen when the table has marked the player as out, and not before.
  const { notice, close, refuse } = useRefusal(
    lobby && openRequest(lobby) ? t("game.requestWaiting") : null,
  );

  const onConfirm = () => {
    if (!refuse()) handleDenialOfCommand();
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans selection:bg-cyan-900 flex flex-col">
      {/* Background Texture Ambient */}
      <div className="fixed inset-0 bg-[radial-gradient(ellipse_at_top_right,var(--tw-gradient-stops))] from-slate-900 via-slate-950 to-black pointer-events-none" />
      <div className="fixed inset-0 opacity-20 bg-[url('https://www.transparenttextures.com/patterns/cubes.png')] pointer-events-none mix-blend-overlay" />

      <main className="relative z-10 max-w-md mx-auto w-full flex-1 flex flex-col">
        <GameHeader
          title={t("denial.title")}
          icon={<AlertTriangle className="w-5 h-5 text-red-500" />}
        />
        <Notices className="mx-6 mt-4" />
        <div className="p-6">
          <div className="flex-1 flex flex-col items-center justify-center space-y-8">
            <div className="w-24 h-24 rounded-full bg-red-900/20 flex items-center justify-center border-4 border-red-900/50 mb-4">
              <AlertTriangle className="w-12 h-12 text-red-500" />
            </div>
            <div className="text-center space-y-4">
              <h1 className="text-3xl font-bold text-white">
                {t("denial.title")}
              </h1>
              <p className="text-slate-400 max-w-xs mx-auto text-lg">
                {t("denial.description")}
              </p>
            </div>
            <div className="w-full space-y-4 pt-8">
              {notice && <InlineError message={notice} onDismiss={close} />}
              <button
                onClick={onConfirm}
                type="button"
                className="w-full py-4 bg-red-600 hover:bg-red-500 text-white rounded-xl font-bold text-lg transition-all shadow-lg shadow-red-900/20 active:scale-95"
              >
                {t("denial.confirm")}
              </button>
              <button
                onClick={onDismiss}
                type="button"
                className="w-full py-4 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl font-bold text-lg transition-all border border-slate-700 active:scale-95"
              >
                {t("actions.cancel")}
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
