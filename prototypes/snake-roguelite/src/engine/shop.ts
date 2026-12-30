import type { Organ, Segment } from "./gut";
import { SHORTEST } from "./snake";

export interface Offer {
  organ: Organ;
  /** In plain segments. */
  price: number;
}

/**
 * The body once it has paid, or null when it cannot: a plain segment must be
 * left to swap, and the snake alive. The plain segments nearest the tail go
 * first, and organs never do.
 */
export function pay(body: readonly Segment[], price: number): Segment[] | null {
  const plain = body.flatMap((s, at) => (at && s === null ? [at] : []));
  const isTooShort = body.length - price < SHORTEST;
  if (plain.length <= price || isTooShort) return null;
  const spent = plain.slice(plain.length - price);
  return body.filter((_, at) => !spent.includes(at));
}

/**
 * The body with the organ in place of the plain segment at `slot`, counted
 * after paying, or null when it cannot pay or that is no plain segment.
 */
export function buy(
  body: readonly Segment[],
  { organ, price }: Offer,
  slot: number,
): Segment[] | null {
  const left = pay(body, price);
  if (!left || !slot || left[slot] !== null) return null;
  left[slot] = organ;
  return left;
}
