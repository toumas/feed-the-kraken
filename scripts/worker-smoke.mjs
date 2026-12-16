import assert from "node:assert/strict";
import PartySocket from "partysocket";

const host = process.env.SMOKE_HOST || "localhost:1999";
const room = process.env.SMOKE_ROOM || `smoke-${Date.now()}`;
const clients = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(check) {
  const until = Date.now() + 10000;
  while (!check()) {
    assert.ok(Date.now() < until, "Timed out waiting for game state");
    await sleep(25);
  }
}
async function connect(id, type = "JOIN_LOBBY") {
  const client = { id, snapshot: null };
  client.socket = new PartySocket({ host, room, id });
  clients.push(client);
  client.socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.type === "STATE_UPDATE") client.snapshot = message.snapshot;
  });
  await waitFor(() => client.socket.readyState === 1);
  client.socket.send(
    JSON.stringify({
      type,
      playerId: id,
      playerName: id,
      playerPhoto: null,
      secret: `${id}-secret`,
    }),
  );
  await waitFor(() =>
    client.snapshot?.context.players.some((p) => p.id === id),
  );
  return client;
}
try {
  const hostClient = await connect(
    "smoke-host",
    process.argv.includes("--restore") ? "JOIN_LOBBY" : "CREATE_LOBBY",
  );
  if (!process.argv.includes("--restore")) {
    for (let i = 1; i < 5; i++) await connect(`smoke-player-${i}`);
    await waitFor(() =>
      clients.every((c) => c.snapshot?.context.players.length === 5),
    );
    hostClient.socket.send(
      JSON.stringify({ type: "START_GAME", playerId: hostClient.id }),
    );
    await waitFor(() =>
      clients.every(
        (c) => Object.keys(c.snapshot?.context.assignments ?? {}).length === 5,
      ),
    );
    clients[1].socket.close();
    await connect("smoke-player-1");
    // A player can only deny command for themselves.
    clients
      .find((c) => c.id === "smoke-player-2")
      .socket.send(
        JSON.stringify({
          type: "DENIAL_OF_COMMAND",
          playerId: "smoke-player-2",
        }),
      );
    await waitFor(() =>
      clients
        .filter((c) => c.socket.readyState === 1)
        .every(
          (c) =>
            c.snapshot.context.players.find((p) => p.id === "smoke-player-2")
              ?.isEliminated,
        ),
    );
  } else {
    assert.equal(hostClient.snapshot.context.players.length, 5);
    assert.equal(
      Object.keys(hostClient.snapshot.context.assignments).length,
      5,
    );
    assert.equal(
      hostClient.snapshot.context.players.find((p) => p.id === "smoke-player-2")
        ?.isEliminated,
      true,
    );
  }
  await sleep(300);
  console.log(
    `PASS ${process.argv.includes("--restore") ? "restart recovery" : "create/join/start/sync/reconnect/action"}: ${room}`,
  );
} finally {
  for (const client of clients) client.socket.close();
}
