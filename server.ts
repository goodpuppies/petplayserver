/**
 * Topic server: relays every JSON message a client sends to every connected client.
 *
 * Deliberately minimal, so it can later be replaced by a DHT or another discovery system.
 * It holds no state beyond the open sockets. Clients (stageforge's SignalingClient) send
 * `{type: "join" | "leave", actorId, topic, nodeId?}` and filter by topic themselves.
 *
 * Port: `PORT` (set by ldeploy, which proxies to it, so it binds loopback), else 8080 on all
 * interfaces. `TOPIC_HOST` overrides the bind address.
 */
const MAX_MESSAGE_BYTES = 16 * 1024;

const clients = new Set<WebSocket>();
const port = Number(Deno.env.get("PORT") ?? 8080);
const hostname = Deno.env.get("TOPIC_HOST") ?? (Deno.env.get("PORT") ? "127.0.0.1" : "0.0.0.0");

function broadcast(text: string): void {
  for (const socket of clients) {
    if (socket.readyState !== WebSocket.OPEN) continue;
    try {
      socket.send(text);
    } catch (error) {
      console.error("send failed:", error);
    }
  }
}

Deno.serve({ hostname, port }, (request) => {
  if (request.headers.get("upgrade") !== "websocket") {
    return new Response("petplay topic server: connect with a WebSocket\n", {
      status: 426,
      headers: { "content-type": "text/plain" },
    });
  }
  const { socket, response } = Deno.upgradeWebSocket(request);
  socket.addEventListener("open", () => {
    clients.add(socket);
    console.log(`client connected (${clients.size} total)`);
  });
  socket.addEventListener("close", () => {
    clients.delete(socket);
    console.log(`client disconnected (${clients.size} total)`);
  });
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string" || event.data.length > MAX_MESSAGE_BYTES) return;
    try {
      // Re-serialize so only well-formed JSON is relayed.
      broadcast(JSON.stringify(JSON.parse(event.data)));
    } catch {
      // Ignore malformed messages.
    }
  });
  return response;
});
