import { useT } from "../i18n/client";
import type { Player } from "../types";

interface WaitingOverlayProps {
  title: string;
  description: string;
  /** Whose answer it is. */
  target: Player | undefined;
  /** The spinner's border colour class, such as "border-cyan-500". */
  spinner: string;
  cancelLabel: string;
  onCancel: () => void;
}

/**
 * The asker's screen while their request waits for the target's answer. The
 * asker can withdraw the request from here.
 */
export function WaitingOverlay({
  title,
  description,
  target,
  spinner,
  cancelLabel,
  onCancel,
}: WaitingOverlayProps) {
  const { t } = useT("common");
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 backdrop-blur-sm animate-in fade-in duration-300">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl p-8 animate-in zoom-in-95 duration-300 flex flex-col items-center mx-4">
        <div
          className={`w-16 h-16 border-4 ${spinner} border-t-transparent rounded-full animate-spin mb-6`}
        />
        <h2 className="text-xl font-bold text-white mb-2">{title}</h2>
        <p className="text-slate-400 text-center">{description}</p>
        {target && (
          <p className="mt-4 text-white font-medium text-center">
            {t("game.waitingFor", { name: target.name })}
          </p>
        )}
        <button
          type="button"
          onClick={onCancel}
          className="mt-6 w-full py-3 px-4 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl font-bold transition-colors"
        >
          {cancelLabel}
        </button>
      </div>
    </div>
  );
}
