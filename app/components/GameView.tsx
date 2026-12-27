import { Anchor, Eye, LogOut, Scissors, Search, Skull } from "lucide-react";
import { useState } from "react";
import { Avatar } from "../components/Avatar";
import { RoleReveal } from "../components/RoleReveal";
import { useT } from "../i18n/client";
import type { Role } from "../types";
import { cn } from "../utils";
import { getRoleColor } from "../utils/role-utils";
import { ActionButtons, type ActionButtonsProps } from "./ActionButtons";
import { TeamComposition } from "./TeamComposition";

interface GameViewProps extends Omit<ActionButtonsProps, "onEndSession"> {
  myRole: Role | null;
  onLeave: () => void;
  className?: string;
}

export function GameView({
  myRole,
  onLeave,
  className,
  ...actions
}: GameViewProps) {
  const { lobby, myPlayerId } = actions;
  const { t } = useT("common");
  const [showEndSessionConfirm, setShowEndSessionConfirm] = useState(false);

  const getRoleDetails = (role: Role | null) => {
    const color = getRoleColor(role);
    switch (role) {
      case "PIRATE":
        return {
          title: t("roles.PIRATE"),
          desc: t("roles.PIRATE_DESC"),
          icon: <Skull className={`w-16 h-16 ${color}`} />,
          color,
        };
      case "CULT_LEADER":
        return {
          title: t("roles.CULT_LEADER"),
          desc: t("roles.CULT_LEADER_DESC"),
          icon: <Eye className={`w-16 h-16 ${color}`} />,
          color,
        };
      case "CULTIST":
        return {
          title: t("roles.CULTIST"),
          desc: t("roles.CULTIST_DESC"),
          icon: <Eye className={`w-16 h-16 ${color}`} />,
          color,
        };
      default:
        return {
          title: t("roles.SAILOR"),
          desc: t("roles.SAILOR_DESC"),
          icon: <Anchor className={`w-16 h-16 ${color}`} />,
          color,
        };
    }
  };

  const roleInfo = getRoleDetails(myRole);

  return (
    <div
      data-testid="game-view"
      className={cn(
        "flex-1 flex flex-col items-center justify-center space-y-6",
        className,
      )}
    >
      {/* Role Reveal Dashboard Hook */}
      <RoleReveal.Root>
        <RoleReveal.Hidden />
        <RoleReveal.Overlay>
          <RoleReveal.Revealed>
            <RoleReveal.Icon>{roleInfo.icon}</RoleReveal.Icon>
            <RoleReveal.Title className={roleInfo.color}>
              {roleInfo.title}
            </RoleReveal.Title>
            <RoleReveal.Description>{roleInfo.desc}</RoleReveal.Description>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <RoleReveal.HideInstruction />
            </div>
            {myRole === "PIRATE" && lobby.assignments && (
              <div
                data-testid="role-team-info"
                className="mt-6 pt-6 border-t border-slate-700 w-full"
              >
                <h3 className="text-red-400 font-bold text-sm uppercase tracking-wider mb-3 text-center">
                  {t("game.pirateCrew")}
                </h3>
                <div className="flex flex-wrap justify-center gap-3">
                  {lobby.players
                    .filter(
                      (p) =>
                        p.id !== myPlayerId &&
                        (lobby.originalRoles?.[p.id] === "PIRATE" ||
                          lobby.assignments?.[p.id] === "PIRATE"),
                    )
                    .map((p) => (
                      <div
                        key={p.id}
                        className="flex flex-col items-center gap-1"
                      >
                        <Avatar
                          url={p.photoUrl}
                          size="sm"
                          className="ring-2 ring-red-900/50"
                        />
                        <span className="text-xs text-red-200/70 font-medium max-w-[60px] truncate">
                          {p.name}
                        </span>
                      </div>
                    ))}
                  {lobby.players.filter(
                    (p) =>
                      p.id !== myPlayerId &&
                      (lobby.originalRoles?.[p.id] === "PIRATE" ||
                        lobby.assignments?.[p.id] === "PIRATE"),
                  ).length === 0 && (
                    <p className="text-xs text-slate-500 italic">
                      {t("game.noPirates")}
                    </p>
                  )}
                </div>
              </div>
            )}

            {myRole === "CULTIST" &&
              lobby.assignments &&
              lobby.originalRoles &&
              // Show "Your Leader" if:
              // 1. Player was converted (original role was NOT Cultist), OR
              // 2. Player is in convertedPlayerIds (original Cultist who was converted and now knows leader)
              (lobby.originalRoles[myPlayerId] !== "CULTIST" ||
                lobby.convertedPlayerIds?.includes(myPlayerId)) && (
                <div
                  data-testid="role-team-info"
                  className="mt-6 pt-6 border-t border-slate-700 w-full"
                >
                  <h3 className="text-purple-400 font-bold text-sm uppercase tracking-wider mb-3 text-center">
                    {t("game.yourLeader")}
                  </h3>
                  <div className="flex flex-wrap justify-center gap-3">
                    {lobby.players
                      .filter(
                        (p) => lobby.assignments?.[p.id] === "CULT_LEADER",
                      )
                      .map((p) => (
                        <div
                          key={p.id}
                          className="flex flex-col items-center gap-1"
                        >
                          <Avatar
                            url={p.photoUrl}
                            size="sm"
                            className="ring-2 ring-purple-900/50"
                          />
                          <span className="text-xs text-purple-200/70 font-medium max-w-[60px] truncate">
                            {p.name}
                          </span>
                        </div>
                      ))}
                  </div>
                </div>
              )}

            {myRole === "CULT_LEADER" && lobby.assignments && (
              <div
                data-testid="role-team-info"
                className="mt-6 pt-6 border-t border-slate-700 w-full"
              >
                <h3 className="text-purple-400 font-bold text-sm uppercase tracking-wider mb-3 text-center">
                  {t("game.yourConverts")}
                </h3>
                <div className="flex flex-wrap justify-center gap-3">
                  {lobby.players
                    .filter(
                      (p) =>
                        p.id !== myPlayerId &&
                        lobby.convertedPlayerIds?.includes(p.id),
                    )
                    .map((p) => (
                      <div
                        key={p.id}
                        className="flex flex-col items-center gap-1"
                      >
                        <Avatar
                          url={p.photoUrl}
                          size="sm"
                          className="ring-2 ring-purple-900/50"
                        />
                        <span className="text-xs text-purple-200/70 font-medium max-w-[60px] truncate">
                          {p.name}
                        </span>
                      </div>
                    ))}
                  {(!lobby.convertedPlayerIds ||
                    lobby.convertedPlayerIds.length === 0) && (
                    <p className="text-xs text-slate-500 italic">
                      {t("game.noConverts")}
                    </p>
                  )}
                </div>
              </div>
            )}
            <RoleReveal.CloseButton />
          </RoleReveal.Revealed>
        </RoleReveal.Overlay>
      </RoleReveal.Root>

      {/* Team Composition */}
      <TeamComposition
        playerCount={
          // Each player sees only the roles they know, so count the deal.
          lobby.roleCounts
            ? Object.values(lobby.roleCounts).reduce((n, c) => n + c, 0)
            : lobby.players.length
        }
        roleCounts={lobby.roleCounts}
      />

      <div className="p-6 bg-slate-900 rounded-xl border border-slate-800 w-full max-w-sm">
        {/* Public Info Section */}
        {lobby.players.some((p) => p.notRole) && (
          <div className="mb-6 pb-6 border-b border-slate-800">
            <h3 className="text-sm text-slate-500 uppercase mb-4 font-bold">
              {t("game.publicInfo")}
            </h3>
            <div className="space-y-3">
              {lobby.players
                .filter((p) => p.notRole)
                .map((p) => {
                  return (
                    <div
                      key={p.id}
                      className="flex items-center gap-3 bg-slate-800/50 p-2 rounded-lg border border-slate-700"
                    >
                      <Avatar url={p.photoUrl} size="sm" />
                      <div>
                        <p className="text-sm font-bold text-slate-200">
                          {p.name}
                        </p>
                        <p
                          className={`text-xs font-bold ${getRoleColor(p.notRole)}`}
                        >
                          {t("game.not")} {t(`roles.${p.notRole}`)}
                        </p>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        <h3 className="text-sm text-slate-500 uppercase mb-4 font-bold">
          {t("game.crewStatus")}
        </h3>
        <div className="mb-6">
          <div className="grid grid-cols-3 gap-3">
            {lobby.players.map((p) => (
              <div
                key={p.id}
                data-testid="sailor-card"
                className="flex flex-col items-center gap-1"
              >
                <div className="relative">
                  <Avatar
                    url={p.photoUrl}
                    size="sm"
                    className={cn(
                      "ring-2",
                      p.isEliminated
                        ? "ring-slate-600 opacity-50 grayscale"
                        : "ring-slate-700",
                      !p.isEliminated && p.isUnconvertible && "ring-purple-500",
                      !p.isEliminated &&
                        p.hasTongue === false &&
                        "ring-amber-500",
                    )}
                  />
                  <div className="absolute -bottom-1 -right-1 flex flex-wrap-reverse justify-end gap-0.5 pointer-events-none max-w-[40px]">
                    {p.isEliminated && (
                      <div className="w-4 h-4 bg-slate-600 rounded-full flex items-center justify-center shadow-sm">
                        <Skull className="w-2.5 h-2.5 text-white" />
                      </div>
                    )}
                    {p.isUnconvertible && (
                      <div className="w-4 h-4 bg-purple-500 rounded-full flex items-center justify-center shadow-sm">
                        <Search className="w-2.5 h-2.5 text-white" />
                      </div>
                    )}
                    {p.hasTongue === false && (
                      <div className="w-4 h-4 bg-amber-500 rounded-full flex items-center justify-center shadow-sm">
                        <Scissors className="w-2.5 h-2.5 text-white" />
                      </div>
                    )}
                    {p.isOnline === false && (
                      <div className="w-4 h-4 bg-red-600 rounded-full flex items-center justify-center shadow-sm">
                        <LogOut className="w-2.5 h-2.5 text-white" />
                      </div>
                    )}
                  </div>
                </div>
                <span
                  className={`text-xs font-medium truncate max-w-[70px] text-center ${p.isEliminated ? "text-slate-600 line-through" : "text-slate-400"}`}
                >
                  {p.name}
                </span>
                <div className="flex flex-col items-center">
                  {p.isEliminated && (
                    <span className="text-[10px] text-slate-500 font-bold uppercase leading-tight">
                      {t("game.eliminated")}
                    </span>
                  )}
                  {p.isUnconvertible && (
                    <span className="text-[10px] text-purple-400 font-bold uppercase leading-tight">
                      {t("game.unconvertible")}
                    </span>
                  )}
                  {p.hasTongue === false && (
                    <span className="text-[10px] text-amber-400 font-bold uppercase leading-tight">
                      {t("game.silenced")}
                    </span>
                  )}
                  {p.isOnline === false && (
                    <span className="text-[10px] text-red-500 font-bold uppercase leading-tight">
                      {t("game.offline")}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        <ActionButtons
          {...actions}
          onEndSession={() => setShowEndSessionConfirm(true)}
        />
      </div>

      {/* Modals have been moved to GamePage */}

      {/* End Session Confirmation Modal */}
      {showEndSessionConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 backdrop-blur-sm animate-in fade-in duration-300">
          <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl p-6 animate-in zoom-in-95 duration-300">
            <h2 className="text-xl font-bold text-white mb-4">
              {t("game.endSession")}
            </h2>
            <p className="text-slate-400 mb-8">{t("game.endSessionDesc")}</p>
            <div className="flex gap-4">
              <button
                type="button"
                onClick={() => setShowEndSessionConfirm(false)}
                className="flex-1 py-3 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl font-bold transition-colors"
              >
                {t("game.stay")}
              </button>
              <button
                type="button"
                onClick={onLeave}
                className="flex-1 py-3 bg-red-600 hover:bg-red-500 text-white rounded-xl font-bold transition-colors"
              >
                {t("game.leave")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
