/**
 * Debug bots and state import. On in development, and in a production
 * build made for end-to-end runs (NEXT_PUBLIC_DEBUG_TOOLS=true at build
 * time), never in a normal production build.
 */
export const debugTools = () =>
  process.env.NODE_ENV === "development" ||
  process.env.NEXT_PUBLIC_DEBUG_TOOLS === "true";
