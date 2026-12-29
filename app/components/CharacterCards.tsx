import { ChevronDown, ScrollText } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { useT } from "../i18n/client";
import { cn } from "../utils";

/**
 * Each card with the time at which its player can use it. The names are those
 * printed on the cards, so they are the same in every language.
 */
export const CHARACTERS = [
  ["Agitator", "afterTeam"],
  ["Archivist", "beforeDraw"],
  ["Bosun", "beforeDraw"],
  ["Captain", "start"],
  ["Chief Cook", "afterTeam"],
  ["Consultant", "beforeTeam"],
  ["Debt Collector", "afterTeam"],
  ["Equalizer", "afterTeam"],
  ["Gunslinger", "always"],
  ["Gunsmith", "always"],
  ["Herbalist", "beforeTeam"],
  ["Instigator", "afterGuns"],
  ["Kleptomaniac", "always"],
  ["Look-Out", "always"],
  ["Master Strategist", "afterGuns"],
  ["Mentor", "always"],
  ["Minstrel", "afterTeam"],
  ["Peacemaker", "afterGuns"],
  ["Rabble-rouser", "afterGuns"],
  ["Smuggler", "beforeDraw"],
  ["Spiritualist", "yellowCard"],
  ["Troublemaker", "afterGuns"],
] as const;

export const pictureOf = (name: string) =>
  `/character-cards/${name.toLowerCase().replace(" ", "-")}.webp`;

/** What every character card does, for players to look up during the voyage. */
export function CharacterCards() {
  const { t } = useT("common");
  const [isOpen, setIsOpen] = useState(false);

  return (
    <section
      data-testid="character-cards"
      className="w-full max-w-sm mx-auto bg-slate-900 rounded-xl border border-slate-800 overflow-hidden"
    >
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
        className="w-full px-4 py-3 flex items-center justify-between bg-slate-800/50 hover:bg-slate-800 transition-colors"
      >
        <span className="flex items-center gap-2 text-slate-300 font-bold text-sm uppercase">
          <ScrollText className="w-4 h-4" />
          {t("characterCards.title")}
        </span>
        <ChevronDown
          className={cn("w-4 h-4 text-slate-400", isOpen && "rotate-180")}
        />
      </button>

      {isOpen && (
        <div className="p-4 space-y-4 text-sm text-slate-300">
          <p className="text-slate-400">{t("characterCards.howToUse")}</p>
          <p className="text-slate-400">{t("characterCards.smallCrew")}</p>
          <dl className="divide-y divide-slate-800">
            {CHARACTERS.map(([name, when]) => (
              <div
                key={name}
                className="py-3 grid grid-cols-[6rem_1fr] grid-rows-[auto_auto_1fr] gap-x-3"
              >
                <dt lang="en" className="col-start-2 font-bold text-slate-100">
                  {name}
                </dt>
                <dd className="col-start-1 row-start-1 row-span-3 self-start aspect-[360/416] rounded-lg overflow-hidden">
                  <Image
                    src={pictureOf(name)}
                    alt=""
                    width={360}
                    height={416}
                    unoptimized
                  />
                </dd>
                <dd className="col-start-2 text-xs font-medium text-cyan-400">
                  {t(`characterCards.when.${when}`)}
                </dd>
                <dd className="col-start-2 mt-1">
                  {t(`characterCards.effects.${name}`)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </section>
  );
}
