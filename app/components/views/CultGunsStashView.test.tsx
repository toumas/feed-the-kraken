"use client";

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CultGunsStashView } from "./CultGunsStashView";

// Default mock values
let mockLobby: any = null;
let mockMyRole = "SAILOR";
let mockMyPlayerId = "player1";
const mockConfirmGunsStashReady = vi.fn();
const mockSubmitGunsStashDistribution = vi.fn(() => true);
const mockSubmitGunsStashAction = vi.fn();
const mockCancelGunsStash = vi.fn();

// Mock the useGame hook
vi.mock("../../context/GameContext", () => ({
  useGame: () => ({
    lobby: mockLobby,
    myRole: mockMyRole,
    myPlayerId: mockMyPlayerId,
    confirmGunsStashReady: mockConfirmGunsStashReady,
    submitGunsStashDistribution: mockSubmitGunsStashDistribution,
    submitGunsStashAction: mockSubmitGunsStashAction,
    cancelGunsStash: mockCancelGunsStash,
  }),
}));

// Mock the translation hook
vi.mock("../../i18n/client", () => ({
  useT: () => ({
    t: (key: string, params?: any) => {
      if (params?.count !== undefined) return `${key}:${params.count}`;
      return key;
    },
  }),
}));

describe("CultGunsStashView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLobby = null;
    mockMyRole = "SAILOR";
    mockMyPlayerId = "player1";
  });

  it("renders null when gunsStashStatus is missing", () => {
    mockLobby = { players: [] };
    const { container } = render(<CultGunsStashView onDismiss={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  it("shows offline participants who still need to confirm readiness", () => {
    mockMyRole = "CULT_LEADER";
    mockLobby = {
      players: [
        { id: "player1", name: "Alice", isEliminated: false, isOnline: true },
        { id: "player2", name: "Bob", isEliminated: false, isOnline: false },
      ],
      gunsStashStatus: {
        state: "WAITING_FOR_PLAYERS",
        readyPlayers: ["player1"],
      },
    };
    render(<CultGunsStashView onDismiss={() => {}} />);
    expect(screen.getByText("Bob")).toBeVisible();
    expect(screen.getByText("game.offline")).toBeVisible();
    expect(screen.getByText("game.waitingForOthers")).toBeVisible();
  });

  it("keeps an offline recipient's allocated guns editable", () => {
    mockMyRole = "CULT_LEADER";
    mockLobby = {
      players: [
        { id: "player1", name: "Alice", isEliminated: false, isOnline: true },
        { id: "player2", name: "Bob", isEliminated: false, isOnline: false },
      ],
      gunsStashStatus: {
        state: "DISTRIBUTION",
        endTime: Date.now() + 30_000,
        distribution: { player2: 3 },
      },
    };
    render(<CultGunsStashView onDismiss={() => {}} />);
    const row = screen.getByText("Bob").closest(".justify-between");
    expect(screen.getByText("game.offline")).toBeVisible();
    const minus = row?.querySelector("svg.lucide-minus")?.closest("button");
    if (!minus)
      throw new Error("Missing offline recipient's allocation controls");
    fireEvent.click(minus);
    expect(mockSubmitGunsStashDistribution).toHaveBeenLastCalledWith({
      player2: 2,
    });
  });

  it("saves removal of the final allocated gun", () => {
    mockMyRole = "CULT_LEADER";
    mockLobby = {
      players: [
        { id: "player1", name: "Alice", isEliminated: false, isOnline: true },
      ],
      gunsStashStatus: { state: "DISTRIBUTION", endTime: Date.now() + 30_000 },
    };
    const { container, rerender } = render(
      <CultGunsStashView onDismiss={() => {}} />,
    );
    const plus = container.querySelector("svg.lucide-plus")?.closest("button");
    const minus = container
      .querySelector("svg.lucide-minus")
      ?.closest("button");
    if (!plus || !minus) throw new Error("Missing allocation controls");
    fireEvent.click(plus);
    expect(mockSubmitGunsStashDistribution).toHaveBeenLastCalledWith({
      player1: 1,
    });
    mockLobby.gunsStashStatus.distribution = { player1: 1 };
    rerender(<CultGunsStashView onDismiss={() => {}} />);
    fireEvent.click(minus);
    expect(mockSubmitGunsStashDistribution).toHaveBeenLastCalledWith({
      player1: 0,
    });
  });

  it("counts quick taps made before the server confirms the first", () => {
    mockMyRole = "CULT_LEADER";
    mockLobby = {
      players: [
        { id: "player1", name: "Alice", isEliminated: false, isOnline: true },
      ],
      gunsStashStatus: { state: "DISTRIBUTION", endTime: Date.now() + 30_000 },
    };
    const { container, rerender } = render(
      <CultGunsStashView onDismiss={() => {}} />,
    );
    const plus = () => {
      const button = container
        .querySelector("svg.lucide-plus")
        ?.closest("button");
      if (!button) throw new Error("Missing allocation controls");
      return button;
    };
    fireEvent.click(plus());
    fireEvent.click(plus());
    expect(mockSubmitGunsStashDistribution).toHaveBeenLastCalledWith({
      player1: 2,
    });
    // The server's late echo of the first tap does not undo the second.
    mockLobby.gunsStashStatus.distribution = { player1: 1 };
    rerender(<CultGunsStashView onDismiss={() => {}} />);
    fireEvent.click(plus());
    expect(mockSubmitGunsStashDistribution).toHaveBeenLastCalledWith({
      player1: 3,
    });
  });

  it("restores the saved allocation without overwriting it on mount", () => {
    mockMyRole = "CULT_LEADER";
    mockLobby = {
      players: [
        { id: "player1", name: "Alice", isEliminated: false, isOnline: true },
      ],
      gunsStashStatus: {
        state: "DISTRIBUTION",
        endTime: Date.now() + 30_000,
        distribution: { player1: 2 },
      },
    };
    const { rerender } = render(<CultGunsStashView onDismiss={() => {}} />);
    expect(screen.getByText("cultGunsStash.usedCount:2")).toBeInTheDocument();
    expect(mockSubmitGunsStashDistribution).not.toHaveBeenCalled();
    mockLobby.gunsStashStatus = {
      state: "DISTRIBUTION",
      endTime: Date.now() + 60_000,
    };
    rerender(<CultGunsStashView onDismiss={() => {}} />);
    expect(screen.getByText("cultGunsStash.usedCount:0")).toBeInTheDocument();
    expect(mockSubmitGunsStashDistribution).not.toHaveBeenCalled();
  });

  describe("COMPLETED phase", () => {
    const players = [
      {
        id: "player1",
        name: "Alice",
        photoUrl: null,
        isEliminated: false,
        isOnline: true,
      },
      {
        id: "player2",
        name: "Bob",
        photoUrl: null,
        isEliminated: false,
        isOnline: true,
      },
    ];

    it("renders public distribution summary with recipients", () => {
      mockLobby = {
        players,
        gunsStashStatus: {
          state: "COMPLETED",
          distribution: { player2: 2 },
          results: { correctAnswers: ["player1"] },
        },
      };

      render(<CultGunsStashView onDismiss={() => {}} />);

      expect(screen.getByText("conversion.ritualComplete")).toBeInTheDocument();
      expect(
        screen.getByText("cultGunsStash.gunsDistribution"),
      ).toBeInTheDocument();
      expect(screen.getByText("Bob")).toBeInTheDocument();
      expect(
        screen.getByText("cultGunsStash.playerReceivedGuns:2"),
      ).toBeInTheDocument();
    });

    it("renders empty state message when no guns were distributed", () => {
      mockLobby = {
        players,
        gunsStashStatus: {
          state: "COMPLETED",
          distribution: {},
          results: { correctAnswers: [] },
        },
      };

      render(<CultGunsStashView onDismiss={() => {}} />);

      expect(
        screen.getByText("cultGunsStash.nobodyReceivedGuns"),
      ).toBeInTheDocument();
    });

    it("shows success feedback when player answered correctly", () => {
      mockMyRole = "SAILOR";
      mockLobby = {
        players,
        gunsStashStatus: {
          state: "COMPLETED",
          results: { correctAnswers: ["player1"] },
        },
      };

      render(<CultGunsStashView onDismiss={() => {}} />);

      expect(screen.getByText("conversion.correctAnswer")).toBeInTheDocument();
    });

    it("shows error feedback when player answered incorrectly", () => {
      mockMyRole = "SAILOR";
      mockLobby = {
        players,
        gunsStashStatus: {
          state: "COMPLETED",
          results: { correctAnswers: ["player2"] },
        },
      };

      render(<CultGunsStashView onDismiss={() => {}} />);

      expect(screen.getByText("conversion.wrongAnswer")).toBeInTheDocument();
    });

    it("does not show quiz feedback to Cult Leader", () => {
      mockMyRole = "CULT_LEADER";
      mockLobby = {
        players,
        gunsStashStatus: {
          state: "COMPLETED",
          results: { correctAnswers: [] },
        },
      };

      render(<CultGunsStashView onDismiss={() => {}} />);

      expect(
        screen.queryByText("conversion.correctAnswer"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText("conversion.wrongAnswer"),
      ).not.toBeInTheDocument();
    });

    it("calls onDismiss when 'Return to Ship' button is clicked", () => {
      mockLobby = {
        players,
        gunsStashStatus: { state: "COMPLETED", distribution: {} },
      };
      const onDismiss = vi.fn();
      render(<CultGunsStashView onDismiss={onDismiss} />);

      fireEvent.click(screen.getByText("conversion.returnToShip"));
      expect(onDismiss).toHaveBeenCalled();
    });
  });
});
