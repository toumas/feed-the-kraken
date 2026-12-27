import {
  AlertTriangle,
  Eye,
  Gavel,
  LogOut,
  type LucideIcon,
  MessageSquare,
  Scissors,
  Search,
  Skull,
  Target,
  X,
} from "lucide-react";
import { useRefusal } from "../hooks/useRefusal";
import { useT } from "../i18n/client";
import type { LobbyState, Player } from "../types";
import { cn } from "../utils";
import { hasCultWon, isUsedUp, openRequest } from "../utils/voyage-actions";
import { InlineError } from "./InlineError";

const TONES = {
  captain:
    "bg-cyan-900/30 hover:bg-cyan-900/50 text-cyan-200 border border-cyan-800/50",
  cult: "bg-amber-950/30 hover:bg-amber-900/50 text-amber-200 border border-amber-900/50",
  danger:
    "bg-red-950/30 hover:bg-red-900/50 text-red-200 border border-red-900/50",
  plain: "bg-slate-800 hover:bg-slate-700 text-slate-300",
  used: "bg-slate-800/50 text-slate-500 border border-slate-800",
};

interface MenuButtonProps {
  icon: LucideIcon;
  tone: keyof typeof TONES;
  label: string;
  onTap: () => void;
}

function MenuButton({ icon: Icon, tone, label, onTap }: MenuButtonProps) {
  return (
    <button
      type="button"
      onClick={onTap}
      className={cn(
        "w-full py-3 px-4 rounded-xl font-bold transition-colors flex items-center gap-3",
        TONES[tone],
      )}
    >
      <span className="w-8 shrink-0 flex justify-center">
        <Icon className="w-5 h-5" />
      </span>
      <span className="text-left">{label}</span>
    </button>
  );
}

export interface ActionButtonsProps {
  lobby: LobbyState;
  myPlayerId: string;
  onOpenCabinSearch: () => void;
  onOpenOffWithTongue: () => void;
  onOpenFlogging: () => void;
  onOpenFeedTheKraken: () => void;
  onStartConversion: () => void;
  onStartGunsStash: () => void;
  onStartCabinSearch: () => void;
  onOpenDenial: () => void;
  onEndSession: () => void;
  onCancelRemovalRequest: () => void;
  onOpenResetGame: () => void;
  onOpenBackToLobby: () => void;
  onOpenFeedback: () => void;
}

/**
 * The buttons of the game screen. A tap does what its button says, or the
 * screen says why not: the table drops what it cannot do now without a word.
 */
export function ActionButtons({
  lobby,
  myPlayerId,
  ...on
}: ActionButtonsProps) {
  const { t } = useT("common");
  // A phone keeps a table only while its player has a seat there.
  const me = lobby.players.find((p) => p.id === myPlayerId) as Player;
  const request = openRequest(lobby);
  const waitingFor = lobby.players.find(
    (p) => p.id === request?.targetPlayerId,
  );
  const over = useRefusal(
    me.isEliminated
      ? t("game.eliminatedCannotAct")
      : hasCultWon(lobby)
        ? t("feedTheKraken.cultWinsDesc")
        : null,
  );
  const busy = useRefusal(request ? t("game.requestWaiting") : null);
  const told = over.notice ? over : busy;

  /** An action of the voyage. `used` says so once it has had all it may. */
  const action = (
    icon: LucideIcon,
    tone: MenuButtonProps["tone"],
    title: string,
    used: string | false,
    act: () => void,
  ) => (
    <MenuButton
      icon={icon}
      tone={used ? "used" : tone}
      label={used ? `${title} (${t("flogging.used")})` : title}
      onTap={() => {
        if (over.refuse()) return;
        if (used) window.alert(used);
        else act();
      }}
    />
  );
  /** A ritual begins with the tap, so the table has to be free for it. */
  const ritual = (start: () => void) => () => {
    if (!busy.refuse()) start();
  };

  return (
    <>
      {told.notice && (
        <div className="fixed top-0 inset-x-0 z-50 p-4 animate-in slide-in-from-top duration-300">
          <InlineError message={told.notice} onDismiss={told.close} />
        </div>
      )}
      <div className="grid grid-cols-[auto] gap-y-3">
        {action(
          Search,
          "captain",
          t("cabinSearch.title"),
          isUsedUp(lobby, "CABIN_SEARCH") && t("cabinSearch.limitReached"),
          on.onOpenCabinSearch,
        )}
        {action(
          Scissors,
          "captain",
          t("offWithTongue.title"),
          isUsedUp(lobby, "OFF_WITH_TONGUE") && t("offWithTongue.alreadyUsed"),
          on.onOpenOffWithTongue,
        )}
        {action(
          Gavel,
          "captain",
          t("flogging.title"),
          isUsedUp(lobby, "FLOGGING") && t("flogging.alreadyUsed"),
          on.onOpenFlogging,
        )}
        {action(
          Skull,
          "captain",
          t("feedTheKraken.title"),
          isUsedUp(lobby, "FEED_KRAKEN") && t("feedTheKraken.limitReached"),
          on.onOpenFeedTheKraken,
        )}
        {/* Only the public limit disables conversion. Whether anyone is left
            to convert is secret, so a ritual runs either way. */}
        {action(
          Eye,
          "cult",
          t("conversion.title"),
          (lobby.conversionCount ?? 0) >= 3 && t("conversion.limitReached"),
          ritual(on.onStartConversion),
        )}
        {action(
          Target,
          "cult",
          t("cultGunsStash.title"),
          lobby.isGunsStashUsed === true && t("cultGunsStash.alreadyUsed"),
          ritual(on.onStartGunsStash),
        )}
        {action(
          Eye,
          "cult",
          t("cabinSearch.cultTitle"),
          lobby.isCultCabinSearchUsed === true && t("cabinSearch.alreadyUsed"),
          ritual(on.onStartCabinSearch),
        )}
        {action(
          AlertTriangle,
          "danger",
          t("denial.title"),
          false,
          on.onOpenDenial,
        )}
        <MenuButton
          icon={LogOut}
          tone="plain"
          label={t("game.endSession")}
          onTap={on.onEndSession}
        />
        {me.isHost && (
          <>
            {waitingFor && (
              <MenuButton
                icon={X}
                tone="cult"
                label={t("game.cancelRequest", { name: waitingFor.name })}
                onTap={on.onCancelRemovalRequest}
              />
            )}
            <MenuButton
              icon={AlertTriangle}
              tone="plain"
              label={t("game.resetGame")}
              onTap={on.onOpenResetGame}
            />
            <MenuButton
              icon={Target}
              tone="plain"
              label={t("game.backToLobby")}
              onTap={on.onOpenBackToLobby}
            />
          </>
        )}
        <MenuButton
          icon={MessageSquare}
          tone="plain"
          label={t("feedback.title")}
          onTap={on.onOpenFeedback}
        />
      </div>
    </>
  );
}
