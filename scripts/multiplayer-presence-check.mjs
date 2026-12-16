import assert from "node:assert/strict";
import PartySocket from "partysocket";

const clients = [];
const room = `presence-${Date.now()}`;
const waitFor = async (check) => {
  const deadline = Date.now() + 5000;
  while (!check()) {
    assert.ok(Date.now() < deadline, "Timed out waiting for multiplayer state");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};
async function connect(id, playerId, type = "JOIN_LOBBY") {
  const client = { snapshot: null };
  client.socket = new PartySocket({ host: "localhost:1999", room, id });
  clients.push(client);
  client.socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.type === "STATE_UPDATE") client.snapshot = message.snapshot;
  });
  await waitFor(() => client.socket.readyState === 1);
  client.socket.send(
    JSON.stringify({
      type,
      playerId,
      playerName: playerId,
      playerPhoto: null,
      secret: `${playerId}-secret`,
    }),
  );
  await waitFor(() =>
    client.snapshot?.context.players.some((p) => p.id === playerId),
  );
  return client;
}
try {
  const host = await connect("host-tab", "host", "CREATE_LOBBY");
  for (let i = 1; i < 5; i++) await connect(`tab-${i}`, `player-${i}`);
  const secondTab = await connect("second-tab", "player-1");
  secondTab.socket.close();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(
    host.snapshot.context.players.find((p) => p.id === "player-1").isOnline,
    true,
    "Closing a duplicate tab must keep the remaining player online",
  );
  console.log("PASS duplicate-tab presence");
  host.socket.send(JSON.stringify({ type: "START_GAME", playerId: "host" }));
  await waitFor(() => host.snapshot?.value?.playing === "idle");
  host.socket.send(
    JSON.stringify({
      type: "FLOGGING_REQUEST",
      playerId: "host",
      targetPlayerId: "player-2",
    }),
  );
  await waitFor(
    () => host.snapshot?.context.floggingStatus?.state === "PENDING",
  );
  clients[2].socket.close();
  await waitFor(
    () =>
      host.snapshot.context.players.find((p) => p.id === "player-2")
        .isOnline === false,
  );
  const replacement = await connect("replacement-tab", "player-2");
  await waitFor(
    () =>
      host.snapshot.context.players.find((p) => p.id === "player-2")
        .isOnline === true,
  );
  assert.equal(host.snapshot.context.floggingStatus.state, "PENDING");
  replacement.socket.send(
    JSON.stringify({
      type: "FLOGGING_CONFIRMATION_RESPONSE",
      hostId: "host",
      confirmed: true,
    }),
  );
  await waitFor(
    () => host.snapshot.context.floggingStatus.state === "COMPLETED",
  );
  console.log("PASS disconnect/reconnect during pending action");
} finally {
  for (const client of clients) client.socket.close();
}
