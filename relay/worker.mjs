import { DurableObject } from "cloudflare:workers";

const PROTOCOL = 1;
const MAX_ROUTES = 64;
const MAX_SOCKETS = 4;
const MAX_EVENTS = 128;
const MAX_EVENTS_PER_MINUTE = 128;
const MAX_TESTS_PER_MINUTE = 12;
const EVENT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ROUTE_BYTES = 2048;
const MAX_GENERIC_BYTES = 16 * 1024;
const MAX_GRAPH_BYTES = 64 * 1024;
const MAX_GRAPH_CHANGES = 100;
const MAX_QUERY_CHARS = 4096;
const MAX_VALIDATION_TOKEN_BYTES = 1024;
const ACK_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const ADMIN_ROUTE_PATH = /^\/v1\/routes\/([a-f0-9]{32})$/;
const WEBHOOK_PATH = /^\/hooks\/([a-f0-9]{32})$/;
const GRAPH_LIFECYCLE_EVENTS = new Set(["reauthorizationRequired", "subscriptionRemoved", "missed"]);
const RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'",
  "X-Content-Type-Options": "nosniff",
};
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

class RelayError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function failure(status, error, headers = {}) {
  return Response.json({ error }, { status, headers: { ...RESPONSE_HEADERS, ...headers } });
}

function isSecret(value) {
  return typeof value === "string" && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
}

function matchesSecret(value, secret) {
  return isSecret(value) && crypto.subtle.timingSafeEqual(encoder.encode(value), encoder.encode(secret));
}

function hexBytes(hex) {
  return Uint8Array.from(hex.match(/../g), (pair) => Number.parseInt(pair, 16));
}

async function readBody(request, limit) {
  if (Number(request.headers.get("Content-Length")) > limit) {
    throw new RelayError(413, "body_too_large");
  }
  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const bytes = new Uint8Array(limit);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, length);
      if (length + value.length > limit) {
        void reader.cancel().catch(() => {});
        throw new RelayError(413, "body_too_large");
      }
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

function parseJson(bytes) {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    throw new RelayError(400, "invalid_json");
  }
}

function parseRouteConfig(bytes) {
  const config = parseJson(bytes);
  if (!config || typeof config !== "object" || Array.isArray(config)
    || Object.keys(config).some((key) => !["validation", "secret", "delivery", "subscriptionId"].includes(key))
    || !isSecret(config.secret)) {
    throw new RelayError(400, "invalid_route");
  }

  const { validation, secret, delivery, subscriptionId } = config;
  if (validation === "microsoft-graph" && delivery === "notification"
    && (subscriptionId === undefined
      || (typeof subscriptionId === "string" && /^[!-~]{1,256}(?![\s\S])/.test(subscriptionId)))) {
    return { validation, secret, delivery, subscriptionId: subscriptionId ?? null };
  }
  if (validation === "hmac-sha256" && ["notification", "json", "raw"].includes(delivery)
    && subscriptionId === undefined) {
    return { validation, secret, delivery, subscriptionId: null };
  }
  throw new RelayError(400, "invalid_route");
}

function graphValidation(url) {
  const tokens = url.searchParams.getAll("validationToken");
  if (!tokens.length) return null;
  if (tokens.length !== 1 || !tokens[0] || encoder.encode(tokens[0]).length > MAX_VALIDATION_TOKEN_BYTES) {
    throw new RelayError(400, "invalid_validation_token");
  }
  return new Response(tokens[0], {
    headers: { ...RESPONSE_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
  });
}

function graphNotification(bytes, route) {
  const changes = parseJson(bytes)?.value;
  if (!Array.isArray(changes) || !changes.length || changes.length > MAX_GRAPH_CHANGES) {
    throw new RelayError(400, "invalid_graph_notification");
  }
  if (changes.some((change) => change?.subscriptionId !== route.subscription_id
    || !matchesSecret(change.clientState, route.secret))) {
    throw new RelayError(403, "invalid_graph_origin");
  }
  return changes.some((change) => GRAPH_LIFECYCLE_EVENTS.has(change.lifecycleEvent)) ? { lifecycle: true } : {};
}

async function hmacNotification(request, route) {
  const signature = request.headers.get("X-Relay-Signature");
  if (!signature?.startsWith("sha256=") || !isSecret(signature.slice(7))) {
    throw new RelayError(403, "invalid_signature");
  }
  const bytes = await readBody(request, MAX_GENERIC_BYTES);
  const key = await crypto.subtle.importKey("raw", hexBytes(route.secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  if (!await crypto.subtle.verify("HMAC", key, hexBytes(signature.slice(7)), bytes)) {
    throw new RelayError(403, "invalid_signature");
  }
  switch (route.delivery) {
    case "json":
      return { body: parseJson(bytes) };
    case "raw":
      return { bodyBase64: btoa(String.fromCharCode(...bytes)) };
    default:
      return {};
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname, search } = url;
    // Prove possession before a manually entered workers.dev address sees
    // any credential. Binding the host prevents forwarding a challenge.
    const challenge = /^\/v1\/pair\/([0-9a-f]{64})$/.exec(pathname);
    if (challenge && !search && request.method === "GET" && isSecret(env.RELAY_KEY)) {
      const key = await crypto.subtle.importKey("raw", hexBytes(env.RELAY_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const signed = await crypto.subtle.sign("HMAC", key, encoder.encode("pair:" + url.hostname + ":" + challenge[1]));
      return Response.json({ proof: btoa(String.fromCharCode(...new Uint8Array(signed))) }, { headers: RESPONSE_HEADERS });
    }
    const isHook = WEBHOOK_PATH.test(pathname) && request.method === "POST";
    const isAdmin = !search && (
      (request.method === "GET" && ["/v1/status", "/v1/events"].includes(pathname))
      || (request.method === "POST" && pathname === "/v1/test")
      || (["PUT", "DELETE"].includes(request.method) && ADMIN_ROUTE_PATH.test(pathname))
    );
    if (!isHook && !isAdmin) return failure(404, "not_found");
    if (!isSecret(env.RELAY_KEY)) return failure(503, "relay_unconfigured");
    if (search.length > MAX_QUERY_CHARS) return failure(414, "query_too_long");

    if (isAdmin) {
      const auth = request.headers.get("Authorization");
      if (!auth?.startsWith("Bearer ") || !matchesSecret(auth.slice(7), env.RELAY_KEY)) {
        return failure(401, "unauthorized", { "WWW-Authenticate": "Bearer" });
      }
      if (pathname === "/v1/status") {
        return Response.json({ protocol: PROTOCOL }, { headers: RESPONSE_HEADERS });
      }
      if (pathname === "/v1/events" && request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return failure(426, "websocket_required", { Upgrade: "websocket" });
      }
    }
    try {
      return await env.RELAY.getByName("personal-relay").fetch(request);
    } catch {
      return failure(503, "relay_unavailable");
    }
  },
};

export class PersonalRelay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS routes (
        id TEXT PRIMARY KEY,
        validation TEXT NOT NULL,
        secret TEXT NOT NULL,
        delivery TEXT NOT NULL,
        subscription_id TEXT,
        version TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY,
        id TEXT UNIQUE NOT NULL,
        route_id TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL,
        frame TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rate_limits (
        name TEXT PRIMARY KEY,
        minute INTEGER NOT NULL,
        count INTEGER NOT NULL
      );
    `);
  }

  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/v1/events") return this.#openSocket();
      if (url.pathname === "/v1/test") return this.#testSocket();
      const adminRoute = ADMIN_ROUTE_PATH.exec(url.pathname);
      if (adminRoute) {
        const routeId = adminRoute[1];
        if (request.method === "PUT") {
          this.#putRoute(routeId, parseRouteConfig(await readBody(request, MAX_ROUTE_BYTES)));
        } else {
          this.sql.exec("DELETE FROM routes WHERE id = ?", routeId);
        }
        return new Response(null, { status: 204, headers: RESPONSE_HEADERS });
      }
      return await this.#handleHook(request, url, WEBHOOK_PATH.exec(url.pathname)[1]);
    } catch (error) {
      if (!(error instanceof RelayError)) throw error;
      const headers = [429, 503].includes(error.status) ? { "Retry-After": "60" } : {};
      return failure(error.status, error.message, headers);
    }
  }

  webSocketMessage(socket, message) {
    if (typeof message !== "string" || message.length > 128) {
      socket.close(1008, "Invalid acknowledgement");
      return;
    }
    let ack;
    try {
      ack = JSON.parse(message);
    } catch {
      socket.close(1008, "Invalid acknowledgement");
      return;
    }
    if (ack?.type !== "ack" || typeof ack.id !== "string" || ack.id.length !== 36 || !ACK_ID.test(ack.id)) {
      socket.close(1008, "Invalid acknowledgement");
      return;
    }
    this.sql.exec("DELETE FROM events WHERE id = ?", ack.id);
  }

  webSocketClose(socket) {
    if (socket.readyState !== WebSocket.CLOSED) socket.close();
  }

  webSocketError(socket) {
    if (socket.readyState === WebSocket.OPEN) socket.close(1011, "Connection error");
  }

  async alarm() {
    this.#pruneExpired(Date.now());
    const { expiresAt } = this.sql.exec("SELECT MIN(expires_at) AS expiresAt FROM events").one();
    if (expiresAt !== null) await this.ctx.storage.setAlarm(expiresAt);
  }

  #getRoute(id) {
    return this.sql.exec("SELECT validation, secret, delivery, subscription_id, version FROM routes WHERE id = ?", id).toArray()[0];
  }

  #putRoute(id, config) {
    this.ctx.storage.transactionSync(() => {
      const route = this.#getRoute(id);
      if (route?.validation === config.validation && route.delivery === config.delivery
        && route.subscription_id === config.subscriptionId && matchesSecret(config.secret, route.secret)) {
        return;
      }
      if (!route && this.sql.exec("SELECT COUNT(*) AS count FROM routes").one().count >= MAX_ROUTES) {
        throw new RelayError(409, "route_limit");
      }
      if (route) this.sql.exec("DELETE FROM events WHERE route_id = ?", id);
      this.sql.exec(`
        INSERT INTO routes (id, validation, secret, delivery, subscription_id, version)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET validation = excluded.validation, secret = excluded.secret,
          delivery = excluded.delivery, subscription_id = excluded.subscription_id, version = excluded.version
      `, id, config.validation, config.secret, config.delivery, config.subscriptionId, crypto.randomUUID());
    });
  }

  async #handleHook(request, url, routeId) {
    const route = this.#getRoute(routeId);
    if (!route) throw new RelayError(404, "not_found");

    let extra;
    if (route.validation === "microsoft-graph") {
      const validation = graphValidation(url);
      if (validation) return validation;
      if (!route.subscription_id) throw new RelayError(503, "route_unbound");
      extra = graphNotification(await readBody(request, MAX_GRAPH_BYTES), route);
    } else {
      extra = await hmacNotification(request, route);
    }
    await this.#queueEvent(routeId, route.version, extra);
    return new Response(null, { status: 202, headers: RESPONSE_HEADERS });
  }

  #openSocket() {
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) throw new RelayError(429, "socket_limit");
    const [client, server] = Object.values(new WebSocketPair());
    this.#pruneExpired(Date.now());
    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify({ type: "ready", protocol: PROTOCOL }));
    for (const { frame } of this.sql.exec("SELECT frame FROM events ORDER BY seq")) server.send(frame);
    return new Response(null, { status: 101, webSocket: client });
  }

  #testSocket() {
    this.#useRateLimit("test", Date.now(), MAX_TESTS_PER_MINUTE);
    const id = crypto.randomUUID();
    this.#broadcast(JSON.stringify({ type: "test", id }));
    return Response.json({ id }, { headers: RESPONSE_HEADERS });
  }

  async #queueEvent(routeId, version, extra) {
    const now = Date.now();
    const id = crypto.randomUUID();
    const expiresAt = now + EVENT_TTL_MS;
    let frame;
    try {
      frame = JSON.stringify({ type: "event", id, routeId, ...extra });
    } catch {
      throw new RelayError(400, "invalid_json");
    }
    this.ctx.storage.transactionSync(() => {
      // Body reads and HMAC verification yield. The route may have been changed or deleted meanwhile.
      if (version !== this.#getRoute(routeId)?.version) throw new RelayError(409, "route_changed");
      this.#pruneExpired(now);
      if (this.sql.exec("SELECT COUNT(*) AS count FROM events").one().count >= MAX_EVENTS) {
        throw new RelayError(503, "queue_full");
      }
      this.#useRateLimit("event", now, MAX_EVENTS_PER_MINUTE);
      this.sql.exec("INSERT INTO events (id, route_id, expires_at, frame) VALUES (?, ?, ?, ?)", id, routeId, expiresAt, frame);
    });

    // Send synchronously after the write so a socket opening next sees a consistent replay.
    // The Durable Object output gate holds the broadcast until the storage writes are durable.
    this.#broadcast(frame);
    const alarmAt = await this.ctx.storage.getAlarm();
    if (alarmAt === null || expiresAt < alarmAt) await this.ctx.storage.setAlarm(expiresAt);
  }

  #pruneExpired(now) {
    this.sql.exec("DELETE FROM events WHERE expires_at <= ?", now);
  }

  #useRateLimit(name, now, limit) {
    const minute = Math.floor(now / 60_000);
    const rate = this.sql.exec("SELECT minute, count FROM rate_limits WHERE name = ?", name).toArray()[0];
    const count = rate?.minute === minute ? rate.count : 0;
    if (count >= limit) throw new RelayError(429, "rate_limit");
    this.sql.exec(`
      INSERT INTO rate_limits (name, minute, count) VALUES (?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET minute = excluded.minute, count = excluded.count
    `, name, minute, count + 1);
  }

  #broadcast(frame) {
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      try {
        socket.send(frame);
      } catch {
        socket.close(1011, "Connection error");
      }
    }
  }
}
