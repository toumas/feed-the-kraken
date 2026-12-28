import { Frown } from "lucide-react";
import { useT } from "../i18n/client";
import type { LobbyState } from "../types";
import { crewOf } from "../utils/crew";
import { Avatar } from "./Avatar";

interface GunsGivenProps {
  lobby: LobbyState;
  /** How many guns each player got. */
  distribution: Record<string, number>;
}

/** Who got the stash's guns, also those who have left since. */
export function GunsGiven({ lobby, distribution }: GunsGivenProps) {
  const { t } = useT("common");
  const recipients = crewOf(lobby).filter(({ id }) => distribution[id] > 0);

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4">
      <div className="flex items-center gap-2 px-2 border-b border-slate-800 pb-3">
        <span className="text-xl">🔫</span>
        <h2 className="text-lg font-bold text-white uppercase tracking-tight">
          {t("cultGunsStash.gunsDistribution")}
        </h2>
      </div>

      {recipients.length > 0 ? (
        <div className="space-y-3">
          {recipients.map(({ id, name, photoUrl }) => (
            <div
              key={id}
              className="flex items-center justify-between p-3 rounded-xl bg-slate-800/50 border border-slate-700/50 group hover:border-amber-500/30 transition-colors"
            >
              <div className="flex items-center gap-3">
                <Avatar
                  url={photoUrl}
                  size="sm"
                  className="w-10 h-10 border border-slate-700"
                />
                <span className="font-bold text-slate-100">{name}</span>
              </div>
              <div className="bg-amber-950/40 px-3 py-1 rounded-full border border-amber-900/50">
                <span className="text-amber-500 font-black font-mono">
                  {t("cultGunsStash.playerReceivedGuns", {
                    count: distribution[id],
                  })}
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
  );
}
