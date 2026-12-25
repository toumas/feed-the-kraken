/**
 * Translates a server text: a translation key, and after the first "|" the
 * name of a player as "name:<name>". A name may hold any character, "|" and
 * ":" included.
 */
export function messageText(
  message: string,
  t: (key: string, params: { name?: string }) => string,
): string {
  const [key] = message.split("|", 1);
  const name = message.slice(key.length + "|name:".length);
  return t(key, { name });
}
