import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import type { Game } from "./ui/game";
import "./ui/styles.css";

declare global {
  interface Window {
    /** Where the page is published, this carries a game over an update. */
    claude?: {
      hot?: {
        data?: unknown;
        ready?: (start: (data: unknown) => void) => void;
        snapshot: (state: () => unknown) => undefined;
      };
    };
  }
}

function start(data: unknown) {
  const saved = data && typeof data === "object" && "run" in data;
  const root = document.getElementById("root") as HTMLElement;
  createRoot(root).render(<App saved={saved ? (data as Game) : undefined} />);
}

const hot = window.claude?.hot;
if (hot?.ready) hot.ready(start);
else start(hot?.data);
