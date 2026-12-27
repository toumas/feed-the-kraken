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

// The lobbies where the player may have a seat, and whether they have left it.
// The phone keeps them, so that a reload does not forget to give a seat back.
const SEATS = "kraken_seats";
const read = (): Record<string, boolean> =>
  JSON.parse(localStorage.getItem(SEATS) ?? "{}");
/** Without a word on whether they left, they have no seat there. */
const mark = (code: string, hasLeft?: boolean) =>
  localStorage.setItem(SEATS, JSON.stringify({ ...read(), [code]: hasLeft }));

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
  /**
   * Gives the seat back on a connection of its own, which tries until it gets
   * through. A new connection holds no seat, and only a seat's own can leave
   * it, so the phone takes the seat to give it up. It does so once, and only
   * if the table still shows the player. Another tab may have stopped it.
   */
  const giveBack = (code: string) => {
    const socket = new PartySocket({ ...server(), room: code });
    let hasAsked: boolean;
    socket.onopen = () => {
      hasAsked = false;
    };
    socket.onmessage = ({ data }) => {
      const { snapshot } = JSON.parse(data);
      if (!snapshot) return;
      const { players } = snapshot.context as { players: { id: string }[] };
      const me = whoAmI();
      if (!read()[code]) socket.close();
      else if (!players.some((p) => p.id === me.playerId)) {
        socket.close();
        mark(code);
      } else if (!hasAsked) {
        hasAsked = true;
        const say = (message: object) => socket.send(JSON.stringify(message));
        say({ type: "JOIN_LOBBY", ...me, seatedOnly: true });
        say({ type: "LEAVE_LOBBY" });
      }
    };
  };

  /** The player leaves this lobby. */
  const start = (code: string) => {
    mark(code, true);
    giveBack(code);
  };

  return {
    start,
    /** The player goes to this lobby. */
    go: (code: string) => mark(code, false),
    /** They have a seat there, and give up any other. */
    arrive(code: string) {
      for (const [other, hasLeft] of Object.entries(read()))
        if (other !== code && !hasLeft) start(other);
    },
    /** Goes on with what an earlier page began. */
    resume() {
      for (const [code, hasLeft] of Object.entries(read()))
        if (hasLeft) giveBack(code);
    },
  };
}
