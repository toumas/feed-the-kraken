import { RotateCcw, Users } from "lucide-react";
import { useDraft } from "../hooks/useDraft";
import { useT } from "../i18n/client";
import type { Role, RoleCounts } from "../types";
import { cn } from "../utils";
import {
  getRoleColor,
  isValidRoleCounts,
  ROLE_KEYS,
} from "../utils/role-utils";

interface RoleCountEditorProps {
  counts: RoleCounts;
  playerCount: number;
  isHost: boolean;
  isCustomized: boolean;
  /** Says whether the counts went. */
  onChange: (counts: RoleCounts) => boolean;
  onReset: () => void;
}

export function RoleCountEditor({
  counts: saved,
  playerCount,
  isHost,
  isCustomized,
  onChange,
  onReset,
}: RoleCountEditorProps) {
  const { t } = useT("common");
  const { value: counts, edit } = useDraft(saved, onChange);
  const total = ROLE_KEYS.reduce((sum, role) => sum + counts[role], 0);
  const isValid = isValidRoleCounts(counts, playerCount);

  const updateCount = (role: Role, value: string) => {
    if (!isHost || role === "CULT_LEADER") return;

    const parsed = Number.parseInt(value, 10);
    const nextValue = Number.isNaN(parsed) ? 0 : Math.max(0, parsed);
    edit({ ...counts, [role]: nextValue });
  };

  return (
    <div className="bg-slate-900/50 border border-slate-800 rounded-xl p-4 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Users className="w-4 h-4 text-slate-400" />
          <span className="text-sm font-bold text-slate-400 uppercase tracking-wider">
            {t("lobby.roleCounts")}
          </span>
        </div>
        <span
          className={cn(
            "text-sm font-mono font-bold",
            isValid ? "text-green-400" : "text-amber-400",
          )}
        >
          {total}/{playerCount}
        </span>
      </div>

      <p className="text-xs text-slate-500">
        {isHost ? t("lobby.roleCountsHostDesc") : t("lobby.roleCountsDesc")}
      </p>

      <div className="grid grid-cols-2 gap-3">
        {ROLE_KEYS.map((role) => (
          <label key={role} className="space-y-1">
            <span className={cn("block text-xs font-bold", getRoleColor(role))}>
              {t(`roles.${role}`)}
            </span>
            <input
              type="number"
              min={role === "CULT_LEADER" ? 1 : 0}
              max={role === "CULT_LEADER" ? 1 : undefined}
              step={1}
              value={counts[role]}
              disabled={!isHost || role === "CULT_LEADER"}
              onChange={(event) => updateCount(role, event.target.value)}
              className={cn(
                "w-full rounded-lg border bg-slate-950 px-3 py-2 text-center font-mono font-bold outline-none transition-colors",
                "border-slate-700 text-slate-100 focus:border-cyan-500",
                (!isHost || role === "CULT_LEADER") &&
                  "cursor-not-allowed text-slate-500 opacity-75",
              )}
              aria-label={t(`roles.${role}`)}
            />
          </label>
        ))}
      </div>

      {!isValid && (
        <p className="text-xs text-amber-300">{t("lobby.invalidRoleCounts")}</p>
      )}

      {isHost && isCustomized && (
        <button
          type="button"
          onClick={onReset}
          className="inline-flex items-center gap-2 text-xs font-bold text-slate-400 transition-colors hover:text-cyan-300"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t("lobby.resetRoleCounts")}
        </button>
      )}
    </div>
  );
}
