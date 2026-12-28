import { useState } from "react";
import { useT } from "../i18n/client";
import type { Player } from "../types";
import { Avatar } from "./Avatar";
import { ProfileEditor } from "./ProfileEditor";

interface MyProfileProps {
  me: Player;
  /** What the player is on this ship. */
  rank: string;
  /** Says whether the profile was saved. */
  onSave: (name: string, photo: string | null) => boolean;
}

/** The player's own name and photo in the lobby, to edit at a tap. */
export function MyProfile({ me, rank, onSave }: MyProfileProps) {
  const { t } = useT("common");
  const [isEditing, setIsEditing] = useState(false);

  if (isEditing)
    return (
      <ProfileEditor.Root
        initialName={me.name}
        initialPhoto={me.photoUrl}
        onSave={(name, photo) => setIsEditing(!onSave(name, photo))}
      >
        <ProfileEditor.Photo />
        <ProfileEditor.Name />
        <ProfileEditor.Submit />
        <button
          type="button"
          onClick={() => setIsEditing(false)}
          className="w-full py-3 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg font-bold transition-colors"
        >
          {t("actions.cancel")}
        </button>
      </ProfileEditor.Root>
    );
  return (
    <div className="flex items-center justify-between">
      <div className="flex items-center space-x-4">
        <Avatar url={me.photoUrl} size="lg" />
        <div>
          <p className="font-bold text-xl text-white">{me.name}</p>
          <p className="text-sm text-cyan-500">{rank}</p>
        </div>
      </div>
      <button
        onClick={() => setIsEditing(true)}
        type="button"
        className="px-4 py-2 text-sm bg-slate-800 hover:bg-slate-700 rounded-lg font-medium text-slate-300"
      >
        {t("lobby.edit")}
      </button>
    </div>
  );
}
