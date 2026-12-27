import { useEffect, useState } from "react";

/**
 * Copies a text, and says for two seconds that it did, or that it could not:
 * the browser may refuse, or have no clipboard on a page without HTTPS.
 */
export function useCopy(text: string) {
  const [outcome, setOutcome] = useState<{ isCopied: boolean } | null>(null);
  useEffect(() => {
    if (!outcome?.isCopied) return;
    const timer = setTimeout(() => setOutcome(null), 2000);
    return () => clearTimeout(timer);
  }, [outcome]);

  return {
    isCopied: outcome?.isCopied === true,
    hasFailed: outcome?.isCopied === false,
    copy: async () => {
      setOutcome(null);
      try {
        await navigator.clipboard.writeText(text);
        setOutcome({ isCopied: true });
      } catch {
        setOutcome({ isCopied: false });
      }
    },
    close: () => setOutcome(null),
  };
}
