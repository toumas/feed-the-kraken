import { useState } from "react";

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * A value of the table's that this player edits, as the player last wrote it.
 * Each edit builds on the one before, so quick edits made before the server
 * answers all count. The answers come in the order of the edits: one to an
 * earlier edit does not undo a later one, also when both wrote the same.
 *
 * An edit that the server does not confirm in ten seconds is dropped, e.g.
 * when its message was lost. It is only hidden, so that a late answer to it is
 * not taken for one to a later edit. `send` says whether an edit went at all.
 */
export function useDraft<T extends object>(
  saved: T,
  send: (next: T) => boolean,
) {
  const [sent, setSent] = useState<T[]>([]);
  const [dropped, setDropped] = useState<T>();
  const [seen, setSeen] = useState(saved);
  if (!same(saved, seen)) {
    setSeen(saved);
    setSent(sent.slice(sent.findIndex((edit) => same(edit, saved)) + 1));
  }

  // Edits are dropped in order: if the last one is not, it is the one to show.
  const last = sent.at(-1);
  return {
    value: last && last !== dropped ? last : saved,
    edit: (next: T) => {
      if (!send(next)) return;
      setSent([...sent, next]);
      setTimeout(() => setDropped(next), 10_000);
    },
  };
}
