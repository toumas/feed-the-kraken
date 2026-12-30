import { Button } from "@ui-sdk/react/button";
import { DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Radio, RadioGroup } from "@ui-sdk/react/radio";
import { useState } from "react";
import { forecast } from "../engine/forecast";
import type { Organ } from "../engine/gut";
import { ROOMS, type Run } from "../engine/run";
import { buy, type Offer, pay } from "../engine/shop";
import { OrganIcon } from "./Body";
import { short } from "./draw";
import { ORGANS } from "./organs";

export function Shop({
  run,
  onBuy,
  onLeave,
}: {
  run: Run;
  onBuy: (offer: Offer, slot: number) => void;
  onLeave: () => void;
}) {
  const [organ, setOrgan] = useState<Organ | null>(null);
  const [wish, setWish] = useState<string | null>(null);
  const offer = run.offers.find((o) => o.organ === organ);
  const left = offer ? pay(run.body, offer.price) : null;
  const body = left ?? run.body;
  const first = body.findIndex((s, i) => i > 0 && s === null);
  const slot = wish && body[Number(wish)] === null ? Number(wish) : first;
  const swapped = offer && buy(run.body, offer, slot);
  const next = ROOMS[run.level + 1];
  return (
    <>
      <DialogTitle>The butcher's counter</DialogTitle>
      <DialogDescription>
        You pay with plain segments from your tail. You are {run.body.length}{" "}
        long, and you die below 3.
      </DialogDescription>
      <RadioGroup
        className="offers"
        aria-label="Organs on sale"
        value={organ}
        onValueChange={(value) => setOrgan(value as Organ)}
      >
        {run.offers.map(({ organ, price }) => {
          const { name, effect } = ORGANS[organ];
          const isDear = !pay(run.body, price);
          return (
            <label key={organ} className="offer" htmlFor={`buy-${organ}`}>
              <Radio id={`buy-${organ}`} value={organ} disabled={isDear} />
              <OrganIcon organ={organ} />
              <span>
                <b>{name}</b>
                <small>{effect}</small>
              </span>
              <span className="price">
                <b>{price}</b>
                <small>{isDear ? "too dear" : "segments"}</small>
              </span>
            </label>
          );
        })}
      </RadioGroup>
      <p id="where" className="where">
        {left ? "Which segment should it replace?" : "Your body, head first"}
      </p>
      <RadioGroup
        className="slots"
        aria-labelledby="where"
        value={left ? String(slot) : null}
        onValueChange={setWish}
      >
        {body.map((segment, i) =>
          i === 0 ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: a segment is its place in the line
            <span key={i} className="slot head" aria-hidden="true" />
          ) : (
            <Radio
              // biome-ignore lint/suspicious/noArrayIndexKey: a segment is its place in the line
              key={i}
              className="slot"
              value={String(i)}
              disabled={!left || segment !== null}
              aria-label={`Segment ${i}: ${segment ? ORGANS[segment].name : "plain"}`}
            >
              {segment ? (
                <OrganIcon organ={segment} />
              ) : offer && i === slot ? (
                <OrganIcon organ={offer.organ} />
              ) : (
                i
              )}
            </Radio>
          ),
        )}
      </RadioGroup>
      <div className="actions">
        <p className="forecast" aria-live="polite">
          Each food pays <b>{short(forecast(run.body))}</b>
          {swapped && (
            <>
              {" "}
              now, and <b>{short(forecast(swapped))}</b> with this
            </>
          )}
        </p>
        <Button
          disabled={!swapped}
          onClick={() => {
            if (!offer) return;
            onBuy(offer, slot);
            setOrgan(null);
            setWish(null);
          }}
        >
          {offer
            ? `Swap in the ${ORGANS[offer.organ].name}`
            : "Pick an organ to buy"}
        </Button>
        <Button className="quiet" onClick={onLeave}>
          Go to room {run.level + 2} ({next.quota} nutrition)
        </Button>
      </div>
    </>
  );
}
