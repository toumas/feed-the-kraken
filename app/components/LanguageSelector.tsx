"use client";

import { Globe } from "lucide-react";
import { useParams, usePathname } from "next/navigation";
import { type Language, languages, PICK } from "../i18n/settings";

const languageNames: Record<Language, string> = {
  en: "English",
  fi: "Suomi",
};

/** Plain links: the server keeps the pick, so it must hear of it. */
export function LanguageSelector() {
  const pathname = usePathname();
  const currentLng = useParams().lng;

  return (
    <div className="flex items-center gap-2">
      <Globe className="w-4 h-4 text-slate-400" />
      <div className="flex gap-1">
        {languages.map((lng) => (
          <a
            key={lng}
            href={pathname.replace(`/${currentLng}`, `/${lng}`) + PICK}
            className={`px-2 py-1 text-xs font-medium rounded transition-colors ${
              currentLng === lng
                ? "bg-cyan-600 text-white"
                : "bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-slate-200"
            }`}
          >
            {languageNames[lng]}
          </a>
        ))}
      </div>
    </div>
  );
}
