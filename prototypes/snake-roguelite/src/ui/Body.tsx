import type { Meal, Organ, Segment } from "../engine/gut";
import { short } from "./draw";
import { ORGANS } from "./organs";

export function OrganIcon({ organ }: { organ: Organ }) {
  const { color, shape } = ORGANS[organ];
  return (
    <svg className="organ" viewBox="0 0 24 24" aria-hidden="true">
      <path d={shape} fill={color} />
    </svg>
  );
}

/** The body from head to tail, with the food in it. */
export function Body({
  body,
  gut = [],
}: {
  body: readonly Segment[];
  gut?: readonly Meal[];
}) {
  const names = body.flatMap((s) => (s ? [ORGANS[s].name] : []));
  const meals = new Map(gut.map((m) => [m.at, m.value * m.pieces]));
  return (
    <div
      className="body"
      role="img"
      aria-label={`${body.length} segments. Organs from the head: ${names.join(", ") || "none"}`}
    >
      {body.map((segment, i) => {
        const meal = meals.get(i);
        return (
          <span
            // A segment is its place in the line.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={i}
            className={i ? "segment" : "segment head"}
          >
            {segment && <OrganIcon organ={segment} />}
            {meal !== undefined && <b className="meal">{short(meal)}</b>}
          </span>
        );
      })}
    </div>
  );
}
