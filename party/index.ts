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
import { denialNotice } from "./machine/prompts";
import { markPlayersOffline, migratePersistedSnapshot } from "./snapshot";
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
      this.gameActor = createActor(gameMachine, {
        snapshot: markPlayersOffline(
          migratePersistedSnapshot(persistedSnapshot),
        ),
      });

    // Subscribe to state changes and broadcast to all clients
    this.gameActor.subscribe((snapshot) => {
      this.broadcastStateUpdate(snapshot);
      // Persist significant state changes
      this.persistSnapshot();
    });

    // Start the actor
    this.gameActor.start();
  }

  /**
   * Handle new client connection
   */
  async onConnect(conn: Connection, _ctx: ConnectionContext) {
    // Send current state to the connecting client
    const snapshot = this.gameActor.getSnapshot();
    conn.send(
      JSON.stringify({
        type: "STATE_UPDATE",
        snapshot: viewFor(this.identity.seats.get(conn.id), snapshot),
      }),
    );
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
        const missingLobby = snapshot.matches({ lobby: "empty" });
        const newPlayerInGame =
          snapshot.matches("playing") &&
          !snapshot.context.players.some(
            (player) => player.id === data.playerId,
          );
        if (missingLobby || newPlayerInGame) {
          sender.send(
            JSON.stringify({
              type: "ERROR",
              message: missingLobby
                ? "errors.lobbyNotFound"
                : "errors.voyageAlreadyStarted",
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

      // A joining tab may hold a seat whose state did not change: it still
      // needs that seat's view in place of the public one it got on connect.
      if (event.type === "CREATE_LOBBY" || event.type === "JOIN_LOBBY")
        sender.send(
          JSON.stringify({
            type: "STATE_UPDATE",
            snapshot: viewFor(
              this.identity.seats.get(sender.id),
              this.gameActor.getSnapshot(),
            ),
          }),
        );

      // Tell the phones a voyage began, so they show its results afresh. A
      // Start that starts nothing stays quiet: the phones would reopen the
      // results their players closed.
      const after = this.gameActor.getSnapshot();
      if (before.matches("lobby") && after.matches("playing"))
        this.broadcast(JSON.stringify(gameStarted(after)));

      // Tell the asker when the prompted player declines.
      if (notice)
        for (const conn of this.getConnections())
          if (this.identity.seats.get(conn.id) === notice.to)
            conn.send(
              JSON.stringify({ type: "ERROR", message: notice.message }),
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
    console.log("Server: Broadcasting State Update:", snapshot.value);
    for (const conn of this.getConnections())
      conn.send(
        JSON.stringify({
          type: "STATE_UPDATE",
          snapshot: viewFor(this.identity.seats.get(conn.id), snapshot),
        }),
      );
  }

  /**
   * Persist the current snapshot to durable storage
   */
  private async persistSnapshot() {
    try {
      const snapshot = this.gameActor.getPersistedSnapshot();
      await this.ctx.storage.put("gameSnapshot", snapshot);
    } catch (error) {
      console.error("Error persisting snapshot:", error);
    }
  }
}

interface Env {
  Main: DurableObjectNamespace<GameServer>;
  QUIZ_DURATION_MS?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return (
      (await routePartykitRequest(request, env)) ??
      new Response("Not Found", { status: 404 })
    );
  },
} satisfies ExportedHandler<Env>;
