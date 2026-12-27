import { useGame } from "../context/GameContext";
import { useT } from "../i18n/client";
import { messageText } from "../utils/message-text";
import { InlineError } from "./InlineError";

/** What the player is told in the lobby and the voyage, until they close it. */
export function Notices({ className }: { className: string }) {
  const { error, setError, declined } = useGame();
  const { t } = useT("common");
  return (
    <>
      {error && (
        <div className={className}>
          <InlineError message={error} onDismiss={() => setError(null)} />
        </div>
      )}
      {declined && (
        <div className={className}>
          <InlineError
            message={messageText(declined.message, t)}
            onDismiss={declined.close}
          />
        </div>
      )}
    </>
  );
}
