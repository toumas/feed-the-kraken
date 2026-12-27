import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock next/navigation
const mockPush = vi.fn();
const mockReplace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    prefetch: vi.fn(),
  }),
  useParams: () => ({ lng: "en" }),
}));

// Mock i18n
vi.mock("../../i18n/client", () => ({
  useT: () => ({
    t: (key: string, params?: { name?: string }) =>
      params?.name ? `${key}(${params.name})` : key,
  }),
}));

// Mock child components
vi.mock("../../components/LobbyView", () => ({
  LobbyView: ({ onLeave }: { onLeave: () => void }) => (
    <div data-testid="lobby-view">
      <button onClick={onLeave} type="button" data-testid="leave-button">
        Leave
      </button>
    </div>
  ),
}));

vi.mock("../../components/InlineError", () => ({
  InlineError: ({ message }: { message: string }) => (
    <div data-testid="inline-error">{message}</div>
  ),
}));

// Mock GameContext values
let mockLobby: { status: string } | null = null;
const mockLeaveLobby = vi.fn(() => true);
let mockError: string | null = null;
const mockCancelConnecting = vi.fn();
let mockCancelledPicks: { reason: string; close: () => void } | undefined;

vi.mock("../../context/GameContext", () => ({
  useGame: () => ({
    lobby: mockLobby,
    myPlayerId: "player1",
    updateMyProfile: vi.fn(),
    leaveLobby: mockLeaveLobby,
    startGame: vi.fn(),
    addBotPlayer: vi.fn(),
    kickPlayer: vi.fn(),
    setRoleDistributionMode: vi.fn(),
    connectionStatus: "connected",
    error: mockError,
    cancelConnecting: mockCancelConnecting,
    cancelledPicks: mockCancelledPicks,
  }),
}));

import LobbyPage from "./page";

describe("LobbyPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLobby = { status: "WAITING" };
    mockError = null;
    mockCancelledPicks = undefined;
  });

  afterEach(() => {
    cleanup();
  });

  describe("Leave Lobby", () => {
    it("shows a rejected-join error and allows returning home", () => {
      mockLobby = null;
      mockError = "Lobby not found.";
      render(<LobbyPage />);
      expect(screen.getByText("Lobby not found.")).toBeVisible();
      expect(screen.queryByText("lobby.connecting")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "actions.cancel" }));
      expect(mockCancelConnecting).toHaveBeenCalled();
    });
    it("renders null after clicking leave to prevent flash", () => {
      const { container, rerender } = render(<LobbyPage />);

      // Initially shows lobby view
      expect(screen.getByTestId("lobby-view")).toBeDefined();

      // Click leave
      fireEvent.click(screen.getByTestId("leave-button"));

      expect(mockLeaveLobby).toHaveBeenCalled();

      // Should render nothing once the lobby is gone
      mockLobby = null;
      rerender(<LobbyPage />);
      expect(container.innerHTML).toBe("");
      expect(mockReplace).toHaveBeenCalledWith("/en/", undefined);
    });
  });

  it("says who cancelled the role selection, by their full name", () => {
    mockCancelledPicks = {
      reason: "actions.cancelledByPlayer|name:Cap: Joe",
      close: vi.fn(),
    };
    render(<LobbyPage />);
    expect(screen.getByTestId("inline-error")).toHaveTextContent(
      "actions.cancelledByPlayer(Cap: Joe)",
    );
  });

  describe("Game Started Redirect", () => {
    it("redirects to /game when lobby status is PLAYING", () => {
      mockLobby = { status: "PLAYING" };
      render(<LobbyPage />);

      expect(mockPush).toHaveBeenCalledWith("/en/game", undefined);
    });
  });
});
