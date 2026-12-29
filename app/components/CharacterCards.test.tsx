import { existsSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import en from "../i18n/locales/en/common.json";
import fi from "../i18n/locales/fi/common.json";
import { CHARACTERS, CharacterCards, pictureOf } from "./CharacterCards";

const page = vi.hoisted(() => ({ lng: "en" }));
vi.mock("next/navigation", () => ({ useParams: () => page }));

describe("CharacterCards", () => {
  it("shows the cards only when it is open", () => {
    page.lng = "en";
    render(<CharacterCards />);
    const button = screen.getByRole("button", { expanded: false });
    expect(screen.queryByText("Agitator")).not.toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.getByText("Agitator")).toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.queryByText("Agitator")).not.toBeInTheDocument();
  });

  it.each([
    ["en", en],
    ["fi", fi],
  ])("shows the time and effect of all 22 cards in %s", (lng, texts) => {
    page.lng = lng;
    const { effects, when } = texts.characterCards;
    render(<CharacterCards />);
    fireEvent.click(screen.getByRole("button"));
    expect(CHARACTERS).toHaveLength(22);
    expect(Object.keys(effects)).toEqual(CHARACTERS.map(([name]) => name));
    for (const [name, time] of CHARACTERS)
      expect(screen.getByText(name).parentElement).toHaveTextContent(
        `${name}${when[time]}${effects[name]}`,
      );
  });

  it("shows the picture of each card", () => {
    page.lng = "en";
    render(<CharacterCards />);
    fireEvent.click(screen.getByRole("button"));
    for (const [name] of CHARACTERS) {
      const src = screen
        .getByText(name)
        .parentElement?.querySelector("img")
        ?.getAttribute("src");
      expect(src).toBe(pictureOf(name));
      expect(existsSync(`public${pictureOf(name)}`)).toBe(true);
    }
  });
});

/** The sentence limits of ASD-STE100. English shows the printed text instead. */
describe("Finnish character cards in simplified language", () => {
  const { title: _, when, effects, ...intro } = fi.characterCards;

  it.each(Object.entries({ ...intro, ...when, ...effects }))(
    "%s",
    (_name, text) => {
      const sentences = text.split(/(?<=[.:])\s+/);
      expect(sentences.length).toBeLessThanOrEqual(6);
      for (const sentence of sentences)
        expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(20);
    },
  );
});
