import type { Organ } from "../engine/gut";

interface Look {
  name: string;
  effect: string;
  color: string;
  /** The shape in a box of 24 by 24, for the board and for the page. */
  shape: string;
  /** The pitch of its sound, in Hz. */
  pitch: number;
}

export const ORGANS: Record<Organ, Look> = {
  stomach: {
    name: "Stomach",
    effect: "Food gains 2",
    color: "#d8402f",
    shape:
      "M9 1h4v4c5-3 10 1 9 8-1 7-7 9-12 7-3-1-4 0-4 3H1c0-6 4-8 7-7 4 1 6-2 3-5-2-2-2-5-2-10z",
    pitch: 330,
  },
  doubler: {
    name: "Doubler",
    effect: "Food counts twice",
    color: "#1f62c4",
    shape:
      "M12 1a5.5 5.5 0 0 1 3.6 9.7 7 7 0 1 1-7.2 0A5.5 5.5 0 0 1 12 1zM12 4.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM12 13a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    pitch: 440,
  },
  splitter: {
    name: "Splitter",
    effect: "Cuts food in two halves. Each half triggers the organs behind it",
    color: "#0b8577",
    shape: "M10.5 3v18A9 9 0 0 1 10.5 3zM13.5 3a9 9 0 0 1 0 18z",
    pitch: 392,
  },
  hoarder: {
    name: "Hoarder",
    effect: "Food gains 1 for each plain segment behind it",
    color: "#87348f",
    shape: "M8 2h8l-2 5c5 2 8 6 7 11-1 5-17 5-18 0C2 13 5 9 10 7z",
    pitch: 294,
  },
  gland: {
    name: "Venom gland",
    effect: "Bursts where you ate. Food gains 1 for each wall it dissolves",
    color: "#3f8f1d",
    shape: "M12 1c3 6 8 9 8 14a8 8 0 0 1-16 0c0-5 5-8 8-14z",
    pitch: 220,
  },
  ghost: {
    name: "Ghost rib",
    effect: "You can cross your own body here",
    color: "#56706a",
    shape:
      "M10.5 2h3v3H21v3h-7.500v3H21v3h-7.500v3H19v3h-5.500v2h-3v-2H5v-3h5.500v-3H3v-3h7.500V8H3V5h7.500z",
    pitch: 262,
  },
};
