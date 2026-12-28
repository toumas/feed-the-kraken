import { useT } from "../i18n/client";
import type { LobbyState, Player } from "../types";
import { sailor } from "../utils/crew";
import { Avatar } from "./Avatar";
import { RoleReveal } from "./RoleReveal";

interface FoundCardProps {
  lobby: LobbyState;
  /** Whose cabin was searched. They may have left since. */
  playerId: string;
}

/** Whose card a Captain's Cabin Search found. */
export function FoundCard({ lobby, playerId }: FoundCardProps) {
  const { t } = useT("common");
  // The table remembers everyone who has left the voyage.
  const { name, photoUrl } = sailor(lobby, playerId) as Player;
  return (
    <>
      <div className="flex justify-center">
        <Avatar url={photoUrl} size="lg" className="ring-4 ring-slate-800" />
      </div>
      <RoleReveal.Description>
        {t("cabinSearch.foundCard", { name })}
      </RoleReveal.Description>
    </>
  );
}
