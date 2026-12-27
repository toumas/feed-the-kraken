import { CODE_LENGTH } from "../types";

/** A ship code as lobbies have it: people space and hyphenate what they copy. */
export const shipCode = (text: string) =>
  text
    .replace(/[\s\p{Dash_Punctuation}]/gu, "")
    .toUpperCase()
    .slice(0, CODE_LENGTH);
