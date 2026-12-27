import PartySocket from "partysocket";

/** Where the lobbies are. */
export const server = () => ({
  host: process.env.NEXT_PUBLIC_PARTYKIT_HOST || "localhost:1999",
  // PartySocket defaults private IPs to ws://, which is blocked as mixed
  // content when the app itself is served over HTTPS.
  protocol:
    typeof window !== "undefined" && window.location.protocol === "https:"
      ? ("wss" as const)
      : undefined,
});

// The lobbies the player has left and may still have a seat in. The phone
// keeps them, so that a reload does not forget to give the seat back.
const LEAVING = "kraken_leaving";
const lobbies = (): string[] =>
  JSON.parse(localStorage.getItem(LEAVING) ?? "[]");
const keep = (codes: string[]) =>
  localStorage.setItem(LEAVING, JSON.stringify(codes));

interface Me {
  playerId: string;
  playerName: string;
  playerPhoto: string | null;
  secret: string;
}

/**
 * Sees to it that a player who left a lobby loses their seat, also if the
 * message that says so was lost: a phone learns late that its connection has
 * died.
 */
export function createLeaving(whoAmI: () => Me) {
  const sockets = new Map<string, PartySocket>();
  const hangUp = (code: string) => sockets.get(code)?.close();

  /** The player is back in this lobby, or has no seat there any more. */
  const stop = (code: string) => {
    hangUp(code);
    keep(lobbies().filter((c) => c !== code));
  };

  /**
   * Gives the seat back on a connection of its own, which tries until it gets
   * through. A new connection holds no seat, and only a seat's own can leave
   * it, so the phone takes the seat to give it up. It does so once, and only
   * if the table still shows the player. Another tab may have stopped it.
   */
  const giveBack = (code: string) => {
    const socket = new PartySocket({ ...server(), room: code });
    sockets.set(code, socket);
    let hasAsked: boolean;
    socket.onopen = () => {
      hasAsked = false;
    };
    socket.onmessage = ({ data }) => {
      const { snapshot } = JSON.parse(data);
      if (!snapshot) return;
      const { players } = snapshot.context as { players: { id: string }[] };
      const me = whoAmI();
      if (!lobbies().includes(code)) hangUp(code);
      else if (!players.some((p) => p.id === me.playerId)) stop(code);
      else if (!hasAsked) {
        hasAsked = true;
        const say = (message: object) => socket.send(JSON.stringify(message));
        say({ type: "JOIN_LOBBY", ...me, seatedOnly: true });
        say({ type: "LEAVE_LOBBY" });
      }
    };
  };

  return {
    stop,
    start(code: string) {
      keep([...lobbies(), code]);
      giveBack(code);
    },
    /** Goes on with what an earlier page began. */
    resume() {
      for (const code of lobbies()) giveBack(code);
    },
  };
}
