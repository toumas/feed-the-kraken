import i18next from "i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import { initReactI18next } from "react-i18next/initReactI18next";
import en from "./locales/en/common.json";
import fi from "./locales/fi/common.json";
import { defaultNS, fallbackLng, languages } from "./settings";

// Both languages are bundled and initialised synchronously, so the server
// and the first browser render use the page's language with no loading gap.
i18next
  .use(initReactI18next)
  .use(LanguageDetector)
  .init({
    resources: { en: { common: en }, fi: { common: fi } },
    supportedLngs: languages,
    fallbackLng,
    lng: undefined, // let detect the language on client side
    fallbackNS: defaultNS,
    defaultNS,
    initAsync: false,
    // React escapes what it draws; escaping here too would show O&#39;Brien.
    interpolation: { escapeValue: false },
    detection: {
      order: ["path", "htmlTag", "cookie", "navigator"],
    },
  });

export default i18next;
