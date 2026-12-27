import { useT } from "../i18n/client";
import type { LobbyState, Role } from "../types";
import { cn } from "../utils";
import { crewOf } from "../utils/crew";
import { Avatar } from "./Avatar";

const PIRATE = {
  title: "text-red-400",
  ring: "ring-red-900/50",
  name: "text-red-200/70",
};
const CULT = {
  title: "text-purple-400",
  ring: "ring-purple-900/50",
  name: "text-purple-200/70",
};

interface RoleTeamProps {
  lobby: LobbyState;
  myRole: Role | null;
  myPlayerId: string;
}

/**
 * The players that a role lets its holder know, on the holder's own card: a
 * Pirate's mates, a convert's leader, or the Cult Leader's converts. They
 * stay on the card when they leave the voyage. The table sends each phone no
 * more roles than its player may know.
 */
export function RoleTeam({ lobby, myRole, myPlayerId }: RoleTeamProps) {
  const { t } = useT("common");
  const {
    assignments = {},
    originalRoles = {},
    convertedPlayerIds = [],
  } = lobby;
  const known = (is: (id: string) => boolean) =>
    crewOf(lobby).filter((p) => p.id !== myPlayerId && is(p.id));

  const team = () => {
    switch (myRole) {
      case "PIRATE":
        return {
          title: t("game.pirateCrew"),
          members: known((id) => originalRoles[id] === "PIRATE"),
          nobody: t("game.noPirates"),
          color: PIRATE,
        };
      case "CULT_LEADER":
        return {
          title: t("game.yourConverts"),
          members: known((id) => convertedPlayerIds.includes(id)),
          nobody: t("game.noConverts"),
          color: CULT,
        };
      case "CULTIST":
        return {
          title: t("game.yourLeader"),
          members: known((id) => assignments[id] === "CULT_LEADER"),
          // One who was dealt the role does not know whom they serve.
          color: CULT,
        };
    }
  };
  const shown = team();
  if (!shown || (shown.members.length === 0 && !shown.nobody)) return;
  const { title, members, nobody, color } = shown;

  return (
    <div
      data-testid="role-team-info"
      className="mt-6 pt-6 border-t border-slate-700 w-full"
    >
      <h3
        className={cn(
          "font-bold text-sm uppercase tracking-wider mb-3 text-center",
          color.title,
        )}
      >
        {title}
      </h3>
      <div className="flex flex-wrap justify-center gap-3">
        {members.map((p) => (
          <div key={p.id} className="flex flex-col items-center gap-1">
            <Avatar
              url={p.photoUrl}
              size="sm"
              className={cn("ring-2", color.ring)}
            />
            <span
              className={cn(
                "text-xs font-medium max-w-[60px] truncate",
                color.name,
              )}
            >
              {p.name}
            </span>
          </div>
        ))}
        {members.length === 0 && (
          <p className="text-xs text-slate-500 italic">{nobody}</p>
        )}
      </div>
    </div>
  );
}
