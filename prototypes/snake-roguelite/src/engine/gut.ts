/** An organ that acts on the food that slides over it. */
export type Digestive =
  | "stomach"
  | "doubler"
  | "splitter"
  | "hoarder"
  | "gland";

/** Any organ. A ghost rib leaves food alone: the head can cross it. */
export type Organ = Digestive | "ghost";

/** A segment of the body: an organ, or null for a plain one. */
export type Segment = Organ | null;

/** Food in the gut. */
export interface Meal {
  /** The segment that lies over it, counted from the head at 0. */
  at: number;
  /** What each of its pieces is worth. */
  value: number;
  pieces: number;
}

/** What a meal finds around it. */
interface Around {
  /** Plain segments behind the organ. */
  plainBehind: number;
  /** Walls that a burst on the meal's cell dissolves. */
  wallsBeside: number;
}

/** What an organ makes of a meal. */
export function digest(
  organ: Digestive,
  { at, value, pieces }: Meal,
  { plainBehind, wallsBeside }: Around,
): Meal {
  switch (organ) {
    case "stomach":
      return { at, value: value + 2, pieces };
    case "doubler":
      return { at, value: value * 2, pieces };
    case "splitter":
      return { at, value: value / 2, pieces: pieces * 2 };
    case "hoarder":
      return { at, value: value + plainBehind, pieces };
    case "gland":
      return { at, value: value + wallsBeside, pieces };
  }
}
