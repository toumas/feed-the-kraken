import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { LanguageSelector } from "./LanguageSelector";

vi.mock("next/navigation", () => ({
  usePathname: () => "/en/game",
  useParams: () => ({ lng: "en" }),
}));

it("links to this page in each language, as the player's pick", () => {
  render(<LanguageSelector />);

  const link = (name: string) =>
    screen.getByRole("link", { name }).getAttribute("href");
  expect(link("English")).toBe("/en/game?pick=1");
  expect(link("Suomi")).toBe("/fi/game?pick=1");
});
