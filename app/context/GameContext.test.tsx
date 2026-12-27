import { act, cleanup, render } from "@testing-library/react";
import usePartySocket from "partysocket/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GameProvider, useGame } from "./GameContext";

// Mock PartySocket
let socketOnMessage: ((event: MessageEvent) => void) | undefined;

vi.mock("partysocket/react", () => {
  return {
    default: vi.fn().mockImplementation((options) => {
      socketOnMessage = options.onMessage;
      return {
        send: vi.fn(),
        close: vi.fn(),
      };
    }),
  };
});

vi.mock("partysocket", () => {
  return {
    default: class MockPartySocket {
      send = vi.fn();
      close = vi.fn();
    },
  };
});

describe("GameContext Navigation Protection", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("adds beforeunload listener when connected to a lobby", () => {
    const addEventListenerSpy = vi.spyOn(window, "addEventListener");
    const removeEventListenerSpy = vi.spyOn(window, "removeEventListener");

    const TestComponent = () => {
      const { connectToLobby, connectionStatus } = useGame();
      // Simulate connection
      useEffect(() => {
        if (connectionStatus === "disconnected") {
          connectToLobby("TEST");
        }
      }, [connectToLobby, connectionStatus]);
      return null;
    };

    render(
      <GameProvider>
        <TestComponent />
      </GameProvider>,
    );

    // The listener is added on mount
    expect(addEventListenerSpy).toHaveBeenCalledWith(
      "beforeunload",
      expect.any(Function),
    );

    // Cleanup
    cleanup();
    expect(removeEventListenerSpy).toHaveBeenCalledWith(
      "beforeunload",
      expect.any(Function),
    );
  });
});

describe("GameContext in a voyage", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    // Clear localStorage between tests
    localStorage.clear();
  });

  // The voyage is at the ritual, with a flogging's result still to be read.
  function arrive() {
    localStorage.setItem("kraken_lobby_code", "TEST");
    localStorage.setItem("kraken_player_id", "p1");
    let game: ReturnType<typeof useGame> | undefined;
    function Probe() {
      game = useGame();
      return null;
    }
    render(
      <GameProvider>
        <Probe />
      </GameProvider>,
    );
    act(() => {
      socketOnMessage?.({
        data: JSON.stringify({
          type: "STATE_UPDATE",
          snapshot: {
            value: { playing: { conversion: "pending" } },
            context: {
              code: "TEST",
              players: [{ id: "p1", name: "Player 1" }],
              kickedPlayerIds: [],
              conversionStatus: { state: "PENDING", responses: {} },
              results: [
                {
                  kind: "flogging",
                  targetPlayerId: "p2",
                  notRole: "PIRATE",
                  at: 1,
                },
              ],
            },
          },
        }),
      } as MessageEvent);
    });
    return () => game as ReturnType<typeof useGame>;
  }

  it("asks before a connected player with a seat leaves the site", () => {
    vi.mocked(usePartySocket).mockReturnValueOnce({
      readyState: 1,
      send: vi.fn(),
      close: vi.fn(),
    } as unknown as ReturnType<typeof usePartySocket>);
    arrive();
    const question = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(question);
    expect(question.defaultPrevented).toBe(true);
  });

  it("keeps an unread result open when its player accepts a ritual", () => {
    const game = arrive();
    act(() => void game().handleRespondConversion(true));
    expect(game().floggingReveal?.targetPlayerId).toBe("p2");
  });

  it("keeps a closed result closed after a reload", () => {
    const game = arrive();
    act(() => game().floggingReveal?.close());
    cleanup();
    expect(arrive()().floggingReveal).toBeUndefined();
  });

  it("clears a rejected join and ignores subsequent disconnected-room messages", () => {
    localStorage.setItem("kraken_lobby_code", "MISSING");
    let captured: ReturnType<typeof useGame> | undefined;
    function Probe() {
      captured = useGame();
      return null;
    }
    render(
      <GameProvider>
        <Probe />
      </GameProvider>,
    );
    act(() => {
      socketOnMessage?.({
        data: JSON.stringify({
          type: "ERROR",
          message: "errors.lobbyNotFound",
          joinRejected: true,
        }),
      } as MessageEvent);
    });
    expect(localStorage.getItem("kraken_lobby_code")).toBeNull();
    expect(captured?.lobby).toBeNull();
    expect(captured?.myRole).toBeNull();
    const rejection = captured?.error;
    expect(rejection).toBeTruthy();
    act(() => {
      socketOnMessage?.({
        data: JSON.stringify({
          type: "STATE_UPDATE",
          snapshot: {
            value: { lobby: "empty" },
            context: { code: "", players: [] },
          },
        }),
      } as MessageEvent);
      socketOnMessage?.({
        data: JSON.stringify({
          type: "ERROR",
          message: "unexpected-overwrite",
        }),
      } as MessageEvent);
    });
    expect(captured?.lobby).toBeNull();
    expect(captured?.error).toBe(rejection);
  });
});

describe("GameContext connection", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  // usePartySocket attaches its handlers after a render, so a socket can open
  // before anyone listens, and onOpen never runs.
  it("joins on a socket that opened before the page listened", async () => {
    localStorage.setItem("kraken_lobby_code", "TEST");
    const socket = { readyState: 1, send: vi.fn(), close: vi.fn() };
    vi.mocked(usePartySocket).mockReturnValue(
      socket as unknown as ReturnType<typeof usePartySocket>,
    );
    render(<GameProvider>{null}</GameProvider>);
    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(socket.send.mock.calls[0][0]).type).toBe("JOIN_LOBBY");
  });

  // A link or a QR code brings its code straight here.
  it.each([
    ["ABCDE", null],
    ["ABCDEF", "ABCDEF"],
    ["ABCDEFG", null],
  ])("joins by a link with the code %s: %s", (code, joined) => {
    let game: ReturnType<typeof useGame> | undefined;
    function Probe() {
      game = useGame();
      return null;
    }
    render(
      <GameProvider>
        <Probe />
      </GameProvider>,
    );
    act(() => game?.joinLobby(code, "Nora", null));
    expect(localStorage.getItem("kraken_lobby_code")).toBe(joined);
    expect(game?.error === null).toBe(joined !== null);
  });
});
