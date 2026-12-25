import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WaitingOverlay } from "./WaitingOverlay";

vi.mock("../i18n/client", () => ({
  useT: () => ({
    t: (key: string, { name = "" } = {}) => `${key} ${name}`.trim(),
  }),
}));

describe("WaitingOverlay", () => {
  it("shows what the asker waits for and lets them cancel", () => {
    const onCancel = vi.fn();
    render(
      <WaitingOverlay
        title="Waiting for Confirmation"
        description="The crewmate must allow the search..."
        target={{
          id: "p2",
          name: "Anne",
          photoUrl: null,
          isHost: false,
          isOnline: false,
          isEliminated: false,
          isUnconvertible: false,
          notRole: null,
          hasTongue: true,
        }}
        spinner="border-cyan-500"
        cancelLabel="Cancel Search"
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText("Waiting for Confirmation")).toBeDefined();
    expect(
      screen.getByText("The crewmate must allow the search..."),
    ).toBeDefined();
    expect(screen.getByText("game.waitingFor Anne")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel Search" }));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
