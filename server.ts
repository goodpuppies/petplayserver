/**
 * Topic server: relays JSON topic records only to clients subscribed to that topic.
 *
 * Deliberately minimal, so it can later be replaced by a DHT or another discovery system.
 * It holds no persistent state beyond open sockets and their topic subscriptions.
 *
 * Protocol:
 * - `{type: "subscribe", topic}` — subscribe this socket to `topic` without announcing a member.
 * - `{type: "unsubscribe", topic}` — unsubscribe this socket from `topic`.
 * - `{type: "join", topic, actorId, routes}` — implicitly subscribes this socket to `topic` and
 *   relays the record to all sockets subscribed to `topic`.
 * - `{type: "leave", topic, actorId, routes}` — relays the record to all sockets subscribed to
 *   `topic` (leaving subscription intact in case other local actors share the topic).
 *
 * Port: `PORT` (set by ldeploy, which proxies to it, so it binds loopback), else 8080 on all
 * interfaces. `TOPIC_HOST` overrides the bind address.
 */
const MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_TOPICS_PER_CLIENT = 128;

const clients = new Set<WebSocket>();
const clientTopics = new Map<WebSocket, Set<string>>();
const topicSubscribers = new Map<string, Set<WebSocket>>();
const port = Number(Deno.env.get("PORT") ?? 8080);
const hostname = Deno.env.get("TOPIC_HOST") ?? (Deno.env.get("PORT") ? "127.0.0.1" : "0.0.0.0");

function subscribe(socket: WebSocket, topic: string): void {
  const topics = clientTopics.get(socket);
  if (!topics) return;
  if (!topics.has(topic) && topics.size >= MAX_TOPICS_PER_CLIENT) return;
  topics.add(topic);
  let subs = topicSubscribers.get(topic);
  if (!subs) topicSubscribers.set(topic, subs = new Set());
  subs.add(socket);
}

function unsubscribe(socket: WebSocket, topic: string): void {
  clientTopics.get(socket)?.delete(topic);
  const subs = topicSubscribers.get(topic);
  if (!subs) return;
  subs.delete(socket);
  if (subs.size === 0) topicSubscribers.delete(topic);
}

function removeClient(socket: WebSocket): void {
  clients.delete(socket);
  const topics = clientTopics.get(socket);
  if (topics) {
    for (const topic of topics) {
      const subs = topicSubscribers.get(topic);
      if (subs) {
        subs.delete(socket);
        if (subs.size === 0) topicSubscribers.delete(topic);
      }
    }
    clientTopics.delete(socket);
  }
}

function broadcastToTopic(topic: string, text: string): void {
  const subs = topicSubscribers.get(topic);
  if (!subs) return;
  for (const socket of subs) {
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
    clientTopics.set(socket, new Set());
    console.log(`client connected (${clients.size} total)`);
  });
  socket.addEventListener("close", () => {
    removeClient(socket);
    console.log(`client disconnected (${clients.size} total)`);
  });
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string" || event.data.length > MAX_MESSAGE_BYTES) return;
    try {
      const parsed = JSON.parse(event.data) as { type?: unknown; topic?: unknown };
      if (!parsed || typeof parsed !== "object") return;
      const topic = typeof parsed.topic === "string" && parsed.topic.length > 0
        ? parsed.topic
        : null;
      if (!topic) return;
      if (parsed.type === "subscribe") {
        subscribe(socket, topic);
        return;
      }
      if (parsed.type === "unsubscribe") {
        unsubscribe(socket, topic);
        return;
      }
      if (parsed.type === "join") {
        subscribe(socket, topic);
        broadcastToTopic(topic, JSON.stringify(parsed));
        return;
      }
      if (parsed.type === "leave") {
        broadcastToTopic(topic, JSON.stringify(parsed));
      }
    } catch {
      // Ignore malformed messages.
    }
  });
  return response;
});
