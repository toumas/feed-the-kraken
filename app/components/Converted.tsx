import { CheckCircle, Eye } from "lucide-react";
import { useT } from "../i18n/client";
import type { LobbyState } from "../types";
import { crewOf } from "../utils/crew";
import { Avatar } from "./Avatar";

interface ConvertedProps {
  lobby: LobbyState;
  myPlayerId: string;
  convertedPlayerId: string | null;
}

/**
 * A conversion's outcome for the two whom it concerns: the convert reads who
 * leads them, and the Cult Leader whom they won. Either may have left since.
 * The table tells nobody else who was converted.
 */
export function Converted({
  lobby: { assignments = {}, ...lobby },
  myPlayerId,
  convertedPlayerId,
}: ConvertedProps) {
  const { t } = useT("common");
  const isMe = convertedPlayerId === myPlayerId;
  const other = crewOf(lobby).find(({ id }) =>
    isMe ? assignments[id] === "CULT_LEADER" : id === convertedPlayerId,
  );
  const Icon = isMe ? Eye : CheckCircle;
  return (
    other && (
      <div className="p-8 bg-amber-950/30 border border-amber-500/50 rounded-2xl text-center space-y-6">
        <Icon className="w-16 h-16 text-amber-500 mx-auto" />
        <h2 className="text-2xl font-black text-amber-500">
          {t(
            isMe
              ? "conversion.youConverted"
              : "conversion.conversionSuccessful",
          )}
        </h2>
        {isMe && <p className="text-amber-200">{t("conversion.nowCultist")}</p>}
        <div className="flex flex-col items-center gap-2">
          {isMe && (
            <p className="text-xs text-amber-500/60 uppercase font-bold">
              {t("conversion.yourLeader")}
            </p>
          )}
          <Avatar url={other.photoUrl} size="lg" />
          <span className="text-lg font-bold text-amber-100">{other.name}</span>
        </div>
        {!isMe && (
          <p className="text-amber-200">{t("conversion.joinedRanks")}</p>
        )}
      </div>
    )
  );
}
