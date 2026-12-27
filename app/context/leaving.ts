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

const sockets = new Map<string, PartySocket>();
const hangUp = (code: string) => sockets.get(code)?.close();

/** The player is back in this lobby, or has no seat there any more. */
export function stopLeaving(code: string) {
  hangUp(code);
  keep(lobbies().filter((c) => c !== code));
}

interface Me {
  playerId: string;
  playerName: string;
  playerPhoto: string | null;
  secret: string;
}

/**
 * Gives the seat back on a connection of its own, which tries until it gets
 * through. A new connection holds no seat, and only a seat's own can leave
 * it, so the phone takes the seat to give it up. It does so once, and only if
 * the table still shows the player: a join would seat them afresh.
 */
function giveBack(code: string, me: Me) {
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
    if (!players.some((p) => p.id === me.playerId)) stopLeaving(code);
    else if (!hasAsked) {
      hasAsked = true;
      const say = (message: object) => socket.send(JSON.stringify(message));
      say({ type: "JOIN_LOBBY", ...me, returning: true });
      say({ type: "LEAVE_LOBBY" });
    }
  };
}

/**
 * Sees to it that the player loses their seat, also if the message that says
 * so was lost: a phone learns late that its connection has died.
 */
export function startLeaving(code: string, me: Me) {
  keep([...lobbies(), code]);
  giveBack(code, me);
}

/** Goes on with what an earlier page began. Returns how to stop. */
export function resumeLeaving(me: Me) {
  for (const code of lobbies()) giveBack(code, me);
  return () => {
    for (const code of sockets.keys()) hangUp(code);
  };
}
