export const fallbackLng = "en";
export const languages = [fallbackLng, "fi"] as const;
export type Language = (typeof languages)[number];
export const defaultNS = "common";
/** Keeps the language the player picked. */
export const cookieName = "i18next";
/** Ends the address of a page that the player asks for in its language. */
export const PICK = "?pick=1";
