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
import { denialNotice } from "./machine/prompts";
import { migratePersistedSnapshot } from "./snapshot";

// =============================================================================
// Server Implementation
// =============================================================================

export class GameServer extends Server<Env> {
  static options = { hibernate: false };

  /**
   * XState actor - single source of truth for game state
   */
  private gameActor: Actor<typeof gameMachine> | null = null;

  /**
   * Which seat each connection holds
   */
  private identity = createIdentity();

  /**
   * Initialize the server and restore state from storage
   */
  async onStart() {
    // Seat secrets live outside the game state, which every client receives.
    this.identity = createIdentity(
      (await this.ctx.storage.get<Record<string, string>>("seatSecrets")) ?? {},
    );

    // Try to restore persisted snapshot from storage
    const persistedSnapshot =
      await this.ctx.storage.get<Snapshot<unknown>>("gameSnapshot");

    if (persistedSnapshot) {
      // Rehydrate actor from persisted snapshot
      this.gameActor = createActor(gameMachine, {
        snapshot: migratePersistedSnapshot(persistedSnapshot),
      });
    } else {
      // Create fresh actor
      this.gameActor = createActor(gameMachine);
    }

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
    if (!this.gameActor) return;

    // Send current state to the connecting client
    const snapshot = this.gameActor.getSnapshot();
    conn.send(
      JSON.stringify({
        type: "STATE_UPDATE",
        snapshot: this.serializeSnapshot(snapshot),
      }),
    );
  }

  /**
   * Handle client disconnection
   */
  async onClose(conn: Connection) {
    const playerId = release(this.identity, conn.id);
    if (!playerId) return;

    // Send disconnect event to the machine
    if (this.gameActor) {
      this.gameActor.send({
        type: "PLAYER_DISCONNECTED",
        playerId,
      });
    }
  }

  /**
   * Handle incoming messages from clients
   *
   * All messages are forwarded to the XState actor as events.
   * The actor handles validation via guards and state transitions.
   */
  async onMessage(sender: Connection, message: string | ArrayBuffer) {
    if (!this.gameActor) return;

    try {
      const data = JSON.parse(
        typeof message === "string"
          ? message
          : new TextDecoder().decode(message),
      ) as GameEvent;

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
      if (event.type === "CREATE_LOBBY" || event.type === "JOIN_LOBBY")
        this.ctx.storage
          .put("seatSecrets", Object.fromEntries(this.identity.secrets))
          .catch((error) => console.error("Error persisting seats:", error));
      // Read the open prompt before the answer closes it.
      const notice = denialNotice(this.gameActor.getSnapshot().context, event);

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

      // For game start, also send GAME_STARTED message for backward compatibility
      if (event.type === "START_GAME") {
        const snapshot = this.gameActor.getSnapshot();
        this.broadcast(
          JSON.stringify({
            type: "GAME_STARTED",
            assignments: snapshot.context.assignments,
          }),
        );
      }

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
   * Broadcast state update to all connected clients
   */
  private broadcastStateUpdate(snapshot: {
    value: unknown;
    context: GameSnapshot["context"];
  }) {
    // Send STATE_UPDATE with full XState snapshot (new format)
    const stateUpdateMessage = JSON.stringify({
      type: "STATE_UPDATE",
      snapshot: this.serializeSnapshot(snapshot),
    });
    console.log("Server: Broadcasting State Update:", snapshot.value);
    this.broadcast(stateUpdateMessage);
  }

  /**
   * Persist the current snapshot to durable storage
   */
  private async persistSnapshot() {
    if (!this.gameActor) return;

    try {
      const snapshot = this.gameActor.getPersistedSnapshot();
      await this.ctx.storage.put("gameSnapshot", snapshot);
    } catch (error) {
      console.error("Error persisting snapshot:", error);
    }
  }

  /**
   * Serialize snapshot for transmission to clients
   */
  private serializeSnapshot(snapshot: {
    value: unknown;
    context: GameSnapshot["context"];
  }): GameSnapshot {
    return {
      value: snapshot.value as GameSnapshot["value"],
      context: snapshot.context,
    };
  }
}

interface Env {
  Main: DurableObjectNamespace<GameServer>;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return (
      (await routePartykitRequest(request, env)) ??
      new Response("Not Found", { status: 404 })
    );
  },
} satisfies ExportedHandler<Env>;
