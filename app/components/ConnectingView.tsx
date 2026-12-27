import { useGame } from "../context/GameContext";
import { useT } from "../i18n/client";
import { InlineError } from "./InlineError";

/** What a page shows until its lobby is there, with a way out. */
export function ConnectingView({ title }: { title: string }) {
  const { connectionStatus, cancelConnecting, error, setError } = useGame();
  const { t } = useT("common");
  return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-100 font-sans">
      <div className="flex flex-col items-center space-y-4">
        {error ? (
          <InlineError message={error} onDismiss={() => setError(null)} />
        ) : (
          <>
            <div className="w-16 h-16 border-4 border-cyan-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-slate-400">{title}</p>
            <p className="text-sm text-slate-500">
              {t("lobby.connectionStatus")}:{" "}
              {t(`lobby.status.${connectionStatus}`)}
            </p>
          </>
        )}
        <button
          type="button"
          onClick={cancelConnecting}
          className="mt-4 text-sm text-red-400 hover:text-red-300 underline"
        >
          {t("actions.cancel")}
        </button>
      </div>
    </div>
  );
}
