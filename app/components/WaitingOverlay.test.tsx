import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WaitingOverlay } from "./WaitingOverlay";

describe("WaitingOverlay", () => {
  it("shows what the asker waits for and lets them cancel", () => {
    const onCancel = vi.fn();
    render(
      <WaitingOverlay
        title="Waiting for Confirmation"
        description="The crewmate must allow the search..."
        spinner="border-cyan-500"
        cancelLabel="Cancel Search"
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText("Waiting for Confirmation")).toBeDefined();
    expect(
      screen.getByText("The crewmate must allow the search..."),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Cancel Search" }));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
