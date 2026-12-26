"use client";

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CultCabinSearchView } from "./CultCabinSearchView";

// Default mock values
let mockLobby: object | null = null;
let mockError: string | null = null;
const mockSetError = vi.fn();
const mockClaimCabinSearchRole = vi.fn();
const mockCancelCabinSearch = vi.fn(() => true);
const mockSubmitCabinSearchAction = vi.fn();

// Mock the useGame hook
vi.mock("../../context/GameContext", () => ({
  useGame: () => ({
    lobby: mockLobby,
    myPlayerId: "player1",
    myRole: "SAILOR",
    claimCabinSearchRole: mockClaimCabinSearchRole,
    cancelCabinSearch: mockCancelCabinSearch,
    submitCabinSearchAction: mockSubmitCabinSearchAction,
    error: mockError,
    setError: mockSetError,
  }),
}));

// Mock the translation hook
vi.mock("../../i18n/client", () => ({
  useT: () => ({
    t: (key: string) => key,
  }),
}));

describe("CultCabinSearchView", () => {
  beforeEach(() => {
    mockSetError.mockClear();
    mockClaimCabinSearchRole.mockClear();
    mockCancelCabinSearch.mockClear();
    mockSubmitCabinSearchAction.mockClear();
    mockLobby = null;
    mockError = null;
  });

  it("restores the saved quiz answer after a reload", async () => {
    mockLobby = {
      players: [],
      cabinSearchStatus: {
        state: "ACTIVE",
        claims: { player1: "CREW" },
        endTime: Date.now() + 30_000,
        playerQuestions: { player1: 0 },
        playerAnswers: { player1: "q0-b" },
      },
    };
    render(<CultCabinSearchView onDismiss={() => {}} />);
    expect(
      (await screen.findByText("quiz.q0_b")).closest("button"),
    ).toHaveClass("border-cyan-500");
  });

  it.each(["captain", "navigator", "lieutenant"])(
    "submits a duplicate %s claim for server cancellation",
    (role) => {
      mockLobby = {
        players: [{ id: "player2", name: "Other" }],
        cabinSearchStatus: {
          state: "SETUP",
          claims: { player2: role.toUpperCase() },
        },
      };
      render(<CultCabinSearchView onDismiss={() => {}} />);
      fireEvent.click(screen.getByText(`cabinSearch.${role}`));
      expect(mockClaimCabinSearchRole).toHaveBeenCalledWith(role.toUpperCase());
      expect(mockSetError).not.toHaveBeenCalled();
    },
  );

  it("renders loading state when lobby is null", () => {
    mockLobby = null;
    const onDismiss = vi.fn();
    render(<CultCabinSearchView onDismiss={onDismiss} />);

    expect(screen.getByText("game.loading")).toBeInTheDocument();
  });

  it("renders loading state when cabinSearchStatus is null", () => {
    mockLobby = {
      players: [
        {
          id: "player1",
          name: "Player 1",
          photoUrl: null,
          isEliminated: false,
          isOnline: true,
        },
      ],
      cabinSearchStatus: null,
    };

    const onDismiss = vi.fn();
    render(<CultCabinSearchView onDismiss={onDismiss} />);

    expect(screen.getByText("game.loading")).toBeInTheDocument();
  });

  it("renders role selection in SETUP state", () => {
    mockLobby = {
      players: [
        {
          id: "player1",
          name: "Player 1",
          photoUrl: null,
          isEliminated: false,
          isOnline: true,
        },
      ],
      cabinSearchStatus: { state: "SETUP", claims: {} },
    };

    const onDismiss = vi.fn();
    render(<CultCabinSearchView onDismiss={onDismiss} />);

    expect(screen.getByText("roleSelection.title")).toBeInTheDocument();
  });

  it("calls cancelCabinSearch, and clears a claim error once there is no claim to make", () => {
    mockLobby = {
      players: [
        {
          id: "player1",
          name: "Player 1",
          photoUrl: null,
          isEliminated: false,
          isOnline: true,
        },
      ],
      cabinSearchStatus: { state: "SETUP", claims: {} },
    };

    const onDismiss = vi.fn();
    const { rerender } = render(<CultCabinSearchView onDismiss={onDismiss} />);

    fireEvent.click(screen.getByText("actions.cancel"));
    expect(mockCancelCabinSearch).toHaveBeenCalled();
    expect(mockSetError).not.toHaveBeenCalled();

    mockLobby = { ...mockLobby, cabinSearchStatus: { state: "CANCELLED" } };
    rerender(<CultCabinSearchView onDismiss={onDismiss} />);
    expect(mockSetError).toHaveBeenCalledWith(null);
  });
});
