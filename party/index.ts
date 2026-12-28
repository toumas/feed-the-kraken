/**
 * PartyServer with XState v5 Integration
 *
 * This server uses an XState actor as the single source of truth for game state.
 * The actor is persisted to durable storage and rehydrated on server restart.
 */

import {
  type Connection,
  type ConnectionContext,
  routePartykitRequest,
  Server,
} from "partyserver";
import { type Actor, createActor, type Snapshot } from "xstate";
import { admit, createIdentity, release } from "./identity";
import { type GameEvent, type GameSnapshot, gameMachine } from "./machine";
import { setQuizDuration } from "./machine/constants";
import { denialNotice, isTooLate } from "./machine/prompts";
import { markPlayersOffline } from "./snapshot";
import { gameStarted, viewFor } from "./visibility";

// =============================================================================
// Server Implementation
// =============================================================================

export class GameServer extends Server<Env> {
  static options = { hibernate: false };

  /**
   * XState actor - single source of truth for game state
   */
  private gameActor: Actor<typeof gameMachine> = createActor(gameMachine);

  /**
   * Which seat each connection holds
   */
  private identity = createIdentity();

  /**
   * Initialize the server and restore state from storage
   */
  async onStart() {
    // Only end-to-end runs set this; see the worker:e2e script.
    setQuizDuration(Number(this.env.QUIZ_DURATION_MS));
    // Seat secrets live outside the game state, which every client receives.
    this.identity = createIdentity(
      (await this.ctx.storage.get<Record<string, string>>("seatSecrets")) ?? {},
    );

    // Try to restore persisted snapshot from storage
    const persistedSnapshot =
      await this.ctx.storage.get<Snapshot<unknown>>("gameSnapshot");

    if (persistedSnapshot)
      this.gameActor = createActor(this.gameActor.logic, {
        snapshot: markPlayersOffline(persistedSnapshot),
      });

    // Subscribe to state changes and broadcast to all clients
    // Save before sending: Cloudflare holds back what is sent while a save
    // runs, and drops it if the save fails, so no phone sees a lost move.
    this.gameActor.subscribe((snapshot) => {
      this.persistSnapshot();
      this.broadcastStateUpdate(snapshot);
    });

    // Start the actor
    this.gameActor.start();
    // A saved game keeps no timers: a running quiz takes up its countdown.
    this.gameActor.send({ type: "RESUME_QUIZ" });
  }

  /**
   * Handle new client connection
   */
  async onConnect(conn: Connection, _ctx: ConnectionContext) {
    // Send current state to the connecting client. Every connection has an
    // id of its own (see freshConnection), so it holds no seat yet.
    conn.send(stateUpdate(undefined, this.gameActor.getSnapshot()));
  }

  /**
   * Handle client disconnection
   */
  async onClose(conn: Connection) {
    this.leave(release(this.identity, conn.id));
  }

  /**
   * Show a seat offline once no connection holds it any more.
   */
  private leave(playerId: string | undefined) {
    if (playerId)
      this.gameActor.send({ type: "PLAYER_DISCONNECTED", playerId });
  }

  /**
   * Handle incoming messages from clients
   *
   * All messages are forwarded to the XState actor as events.
   * The actor handles validation via guards and state transitions.
   */
  async onMessage(sender: Connection, message: string | ArrayBuffer) {
    try {
      const data = JSON.parse(
        typeof message === "string"
          ? message
          : new TextDecoder().decode(message),
      ) as GameEvent;
      // Every message names its type; anything else is unreadable (null
      // throws here too).
      if (typeof data.type !== "string") throw new TypeError("No event type");

      if (data.type === "JOIN_LOBBY") {
        const snapshot = this.gameActor.getSnapshot();
        const { players, kickedPlayerIds } = snapshot.context;
        const isSeated = players.some((player) => player.id === data.playerId);
        const refusal = snapshot.matches({ lobby: "empty" })
          ? "errors.lobbyNotFound"
          : snapshot.matches("playing") && !isSeated
            ? "errors.voyageAlreadyStarted"
            : // A phone that comes back by itself does not bring back a player
              // the host removed; the player can, by joining again.
              data.returning && kickedPlayerIds.includes(data.playerId)
              ? "errors.youWereKicked"
              : // Nor one who left in another tab.
                data.seatedOnly && !isSeated
                ? "errors.seatLeft"
                : undefined;
        if (refusal) {
          sender.send(
            JSON.stringify({
              type: "ERROR",
              message: refusal,
              joinRejected: true,
            }),
          );
          return;
        }
      }

      const admission = admit(this.identity, sender.id, data);
      if (admission.kind === "drop") return;
      if (admission.kind === "reject") {
        sender.send(
          JSON.stringify({
            type: "ERROR",
            message: admission.error,
            joinRejected: true,
          }),
        );
        return;
      }
      const event = admission.event;
      this.leave(admission.offline);
      if (event.type === "CREATE_LOBBY" || event.type === "JOIN_LOBBY")
        this.ctx.storage
          .put("seatSecrets", Object.fromEntries(this.identity.secrets))
          .catch((error) => console.error("Error persisting seats:", error));
      // Read the open prompt before the answer closes it.
      const before = this.gameActor.getSnapshot();
      const notice = denialNotice(before.context, event);
      if (isTooLate(before.context, event))
        sender.send(
          JSON.stringify({ type: "ERROR", message: "game.requestWaiting" }),
        );

      // Inject room code for CREATE_LOBBY events
      if (event.type === "CREATE_LOBBY") {
        this.gameActor.send({
          ...event,
          code: this.name.toUpperCase(),
        });
      } else if (event.type === "CLAIM_CULT_CABIN_SEARCH_ROLE") {
        // Players who have lost their tongue cannot claim Captain in Cult Cabin Search
        const snapshot = this.gameActor.getSnapshot();
        const player = snapshot.context.players.find(
          (p) => p.id === event.playerId,
        );
        if (event.role === "CAPTAIN" && player?.hasTongue === false) {
          sender.send(
            JSON.stringify({
              type: "ERROR",
              message: "errors.silencedCannotClaimCaptain",
            }),
          );
          return;
        }
        this.gameActor.send(event);
      } else {
        // Forward other events directly to the XState actor
        this.gameActor.send(event);
      }

      // Tell the phones a voyage began. A page loaded before 2026-12-25 shows
      // its results afresh then, so a Start that starts nothing stays quiet:
      // that page would reopen the results its player closed.
      const after = this.gameActor.getSnapshot();
      if (before.matches("lobby") && after.matches("playing"))
        this.broadcast(JSON.stringify(gameStarted(after)));

      // Tell the asker when the prompted player declines. The game keeps the
      // answer for them; this is for pages loaded before it did.
      if (notice)
        for (const conn of this.getConnections())
          if (this.identity.seats.get(conn.id) === notice.to)
            conn.send(
              JSON.stringify({
                type: "ERROR",
                message: notice.message,
                isKept: true,
              }),
            );
    } catch (error) {
      console.error("Error handling message:", error);
      sender.send(
        JSON.stringify({
          type: "ERROR",
          message: "Invalid message format",
        }),
      );
    }
  }

  // ===========================================================================
  // Helper Methods
  // ===========================================================================

  /**
   * Send each connection the view of the seat it holds
   */
  private broadcastStateUpdate(snapshot: {
    value: unknown;
    context: GameSnapshot["context"];
  }) {
    for (const conn of this.getConnections())
      conn.send(stateUpdate(this.identity.seats.get(conn.id), snapshot));
  }

  /**
   * Saves the game. A failed save needs no handling here: Cloudflare restarts
   * the server from the last save and drops what was sent meanwhile.
   */
  private persistSnapshot() {
    void this.ctx.storage.put(
      "gameSnapshot",
      this.gameActor.getPersistedSnapshot(),
    );
  }
}

interface Env {
  Main: DurableObjectNamespace<GameServer>;
  QUIZ_DURATION_MS?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return (
      (await routePartykitRequest(request, env, {
        onBeforeConnect: freshConnection,
      })) ?? new Response("Not Found", { status: 404 })
    );
  },
} satisfies ExportedHandler<Env>;

/**
 * The game as one seat sees it, and the time here: a phone's own clock may be
 * off, and it has a quiz to count down.
 */
const stateUpdate = (
  seat: string | undefined,
  snapshot: Parameters<typeof viewFor>[1],
) =>
  JSON.stringify({
    type: "STATE_UPDATE",
    time: Date.now(),
    snapshot: viewFor(seat, snapshot),
  });

/**
 * Gives every connection an id of its own. A phone sends the same id (_pk)
 * on each reconnect, and its old connection may close after the new one has
 * rejoined; without its own id, that close would take the phone's seat, and
 * partyserver would forget the new connection, which files by id. With no
 * _pk, partyserver makes a fresh one.
 */
function freshConnection(request: Request) {
  const url = new URL(request.url);
  url.searchParams.delete("_pk");
  return new Request(url, request);
}
