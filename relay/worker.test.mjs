import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once, on } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import WebSocket from "ws";

const config = JSON.parse(await readFile(new URL("./wrangler.jsonc", import.meta.url), "utf8"));
const KEY = randomBytes(32).toString("hex");
const SECRET = randomBytes(32).toString("hex");
const ADMIN = { Authorization: `Bearer ${KEY}` };
const GRAPH = { validation: "microsoft-graph", secret: SECRET, delivery: "notification" };
const OPTIONS = { timeout: 15_000 };

async function startRelay(t, { secret = KEY, statePath } = {}) {
  const instance = new Miniflare(convertV4MiniflareOptions({
    name: config.name,
    scriptPath: fileURLToPath(new URL(config.main, import.meta.url)),
    modules: true,
    host: "localhost",
    port: 0,
    cf: false,
    telemetry: { enabled: false },
    resourcePersistencePath: statePath,
    compatibilityDate: config.compatibility_date,
    durableObjects: Object.fromEntries(config.durable_objects.bindings.map(({ name, class_name }) => [
      name, { className: class_name, useSQLite: true },
    ])),
    bindings: { RELAY_KEY: secret },
  }));
  t.after(() => instance.dispose());
  const origin = await instance.ready;
  const address = new URL("/v1/events", origin);
  address.protocol = "ws:";
  return {
    instance,
    address,
    request: (path, options) => fetch(new URL(path, origin), { signal: t.signal, ...options }),
  };
}

function routeId() {
  return randomBytes(16).toString("hex");
}

function requestRoute(relay, id, configuration) {
  return relay.request(`/v1/routes/${id}`, {
    method: "PUT", headers: ADMIN, body: JSON.stringify(configuration),
  });
}

function sendGraph(relay, id, value) {
  return relay.request(`/hooks/${id}`, { method: "POST", body: JSON.stringify({ value }) });
}

function signature(body) {
  return `sha256=${createHmac("sha256", Buffer.from(SECRET, "hex")).update(body).digest("hex")}`;
}

async function connect(t, relay) {
  const socket = new WebSocket(relay.address, { headers: ADMIN, handshakeTimeout: 3000 });
  t.after(() => {
    if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
  });
  const messages = on(socket, "message", { signal: t.signal, close: ["close"] });
  const next = async () => {
    const message = await messages.next();
    assert.equal(message.done, false, "expected a WebSocket frame");
    return JSON.parse(message.value[0].toString());
  };
  await once(socket, "open");
  assert.deepEqual(await next(), { type: "ready", protocol: 1 });
  return { socket, next };
}

async function disconnect(socket) {
  const closed = once(socket, "close");
  socket.close();
  await closed;
}

async function probe(relay, connection) {
  const response = await relay.request("/v1/test", { method: "POST", headers: ADMIN });
  assert.equal(response.status, 200);
  const { id } = await response.json();
  assert.match(id, /^[a-f0-9-]{36}$/);
  if (connection) assert.deepEqual(await connection.next(), { type: "test", id });
}

test("requires bearer auth on admin paths and a native WebSocket upgrade", OPTIONS, async (t) => {
  const relay = await startRelay(t);
  const challenge = randomBytes(32).toString("hex");
  const proof = await relay.request("/v1/pair/" + challenge);
  const expected = createHmac("sha256", Buffer.from(KEY, "hex")).update("pair:" + relay.address.hostname + ":" + challenge).digest("base64");
  assert.deepEqual(await proof.json(), { proof: expected });
  assert.equal((await relay.request("/v1/status")).status, 401);
  assert.equal((await relay.request("/v1/status", {
    headers: { Authorization: `Bearer ${SECRET}` },
  })).status, 401);
  const status = await relay.request("/v1/status", { headers: ADMIN });
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), { protocol: 1 });
  assert.equal((await relay.request("/v1/status?authorization=test")).status, 404);
  assert.equal((await relay.request("/unrecognized", { headers: ADMIN })).status, 404);
  assert.equal((await relay.request("/v1/events", { headers: ADMIN })).status, 426);
  assert.equal((await relay.request(`/hooks/${routeId()}`, { method: "POST" })).status, 404);
  assert.equal((await relay.request(`/v1/routes/${routeId()}`, {
    method: "PUT", body: JSON.stringify(GRAPH),
  })).status, 401);

  const unauthorized = new WebSocket(relay.address, { handshakeTimeout: 3000 });
  unauthorized.on("error", () => {});
  const [, upgradeResponse] = await once(unauthorized, "unexpected-response");
  upgradeResponse.resume();
  unauthorized.terminate();
  assert.equal(upgradeResponse.statusCode, 401);

  await probe(relay);
  const connection = await connect(t, relay);
  // The next frame is the new live probe, so the offline probe was not replayed.
  await probe(relay, connection);
  await disconnect(connection.socket);
});

test("authenticates Graph batches and replays one minimal event until ack after a runtime restart", OPTIONS, async (t) => {
  const statePath = await mkdtemp(join(tmpdir(), "agent-control-relay-"));
  const first = await startRelay(t, { statePath });
  const id = routeId();
  assert.equal((await requestRoute(first, id, { ...GRAPH, delivery: "json" })).status, 400);
  assert.equal((await requestRoute(first, id, { ...GRAPH, secret: `${SECRET.slice(1)}\n` })).status, 400);
  assert.equal((await requestRoute(first, id, GRAPH)).status, 204);
  const token = "Validation: + / & <opaque>";
  const challenge = await first.request(`/hooks/${id}?validationToken=${encodeURIComponent(token)}`, { method: "POST" });
  assert.equal(challenge.status, 200);
  assert.match(challenge.headers.get("content-type"), /^text\/plain/);
  assert.equal(challenge.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await challenge.text(), token);

  const change = { clientState: SECRET, subscriptionId: "test-subscription", resourceData: { text: "private" } };
  assert.equal((await sendGraph(first, id, [change])).status, 503);
  assert.equal((await requestRoute(first, id, { ...GRAPH, subscriptionId: change.subscriptionId })).status, 204);
  assert.equal((await sendGraph(first, id, [change, { ...change, clientState: KEY }])).status, 403);
  assert.equal((await sendGraph(first, id, [{ ...change, subscriptionId: "elsewhere" }])).status, 403);
  assert.equal((await sendGraph(first, id, [change])).status, 202);
  await first.instance.dispose();

  const restarted = await startRelay(t, { statePath });
  t.after(() => rm(statePath, { recursive: true, force: true }));
  const connection = await connect(t, restarted);
  const event = await connection.next();
  assert.match(event.id, /^[a-f0-9-]{36}$/);
  assert.deepEqual(event, { type: "event", id: event.id, routeId: id });
  // The probe would be preceded by another event if a rejected batch had been queued.
  await probe(restarted, connection);
  await disconnect(connection.socket);

  const reconnected = await connect(t, restarted);
  assert.deepEqual(await reconnected.next(), event);
  reconnected.socket.send(JSON.stringify({ type: "ack", id: event.id }));
  await disconnect(reconnected.socket);
  const cleared = await connect(t, restarted);
  await probe(restarted, cleared);
  await disconnect(cleared.socket);
});

test("sends a lifecycle hint on a socket kept across Durable Object hibernation", OPTIONS, async (t) => {
  const relay = await startRelay(t);
  const id = routeId();
  const subscriptionId = "test-subscription";
  assert.equal((await requestRoute(relay, id, { ...GRAPH, subscriptionId })).status, 204);
  const connection = await connect(t, relay);
  await relay.instance.unsafeEvictDurableObject(config.name, "PersonalRelay", {
    name: "personal-relay", webSockets: "hibernate",
  });
  const change = { subscriptionId, clientState: SECRET, lifecycleEvent: "subscriptionRemoved" };
  assert.equal((await sendGraph(relay, id, [change])).status, 202);
  const event = await connection.next();
  assert.deepEqual(event, { type: "event", id: event.id, routeId: id, lifecycle: true });
  await disconnect(connection.socket);
});

test("authenticates exact bytes for generic JSON and raw replies, without forwarding headers", OPTIONS, async (t) => {
  const relay = await startRelay(t);
  const connection = await connect(t, relay);
  for (const delivery of ["json", "raw"]) {
    const id = routeId();
    assert.equal((await requestRoute(relay, id, { validation: "hmac-sha256", secret: SECRET, delivery })).status, 204);
    const body = delivery === "json" ? '{"sample":"value"}\n' : Buffer.from([0, 0xff, 7, 0x80]);
    const signedHeaders = { "X-Relay-Signature": signature(body), Authorization: "private", Cookie: "private" };
    assert.equal((await relay.request(`/hooks/${id}`, {
      method: "POST", headers: signedHeaders, body: "changed after signing",
    })).status, 403);
    assert.equal((await relay.request(`/hooks/${id}`, {
      method: "POST", headers: signedHeaders, body,
    })).status, 202);
    const event = await connection.next();
    const extra = delivery === "json" ? { body: { sample: "value" } } : { bodyBase64: body.toString("base64") };
    assert.deepEqual(event, { type: "event", id: event.id, routeId: id, ...extra });
    connection.socket.send(JSON.stringify({ type: "ack", id: event.id }));
  }
  await disconnect(connection.socket);
});

test("limits streamed payloads and probes, and removes only the deleted route's deliveries", OPTIONS, async (t) => {
  const relay = await startRelay(t);
  const generic = { validation: "hmac-sha256", secret: SECRET, delivery: "notification" };
  const id = routeId();
  const kept = routeId();
  assert.equal((await requestRoute(relay, id, generic)).status, 204);
  assert.equal((await requestRoute(relay, kept, generic)).status, 204);
  const size = 9 * 1024;
  const headers = { "X-Relay-Signature": signature(Buffer.alloc(size * 2)) };
  const response = await relay.request(`/hooks/${id}`, {
    method: "POST", headers, duplex: "half",
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(size));
        controller.enqueue(new Uint8Array(size));
        controller.close();
      },
    }),
  });
  assert.equal(response.status, 413);
  for (const activeId of [id, kept]) {
    assert.equal((await relay.request(`/hooks/${activeId}`, {
      method: "POST", headers: { "X-Relay-Signature": signature("") },
    })).status, 202);
  }
  assert.equal((await requestRoute(relay, kept, generic)).status, 204);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await relay.request(`/v1/routes/${id}`, { method: "DELETE", headers: ADMIN })).status, 204);
  }
  assert.equal((await relay.request(`/hooks/${id}`, { method: "POST" })).status, 404);
  const connection = await connect(t, relay);
  const event = await connection.next();
  assert.deepEqual(event, { type: "event", id: event.id, routeId: kept });
  await probe(relay, connection);
  await disconnect(connection.socket);

  // Two windows could be observed around a minute boundary, so use enough
  // requests to exceed the limit even if the run straddles the boundary.
  const probes = await Promise.all(Array.from({ length: 25 }, () =>
    relay.request("/v1/test", { method: "POST", headers: ADMIN })));
  assert.ok(probes.some((probeResponse) => probeResponse.status === 429));
  assert.ok(probes.every((probeResponse) => [200, 429].includes(probeResponse.status)));
});

test("keeps all accepted offline events when the queue fills", OPTIONS, async (t) => {
  const relay = await startRelay(t);
  const id = routeId();
  const subscriptionId = "test-subscription";
  assert.equal((await requestRoute(relay, id, { ...GRAPH, subscriptionId })).status, 204);
  const change = { clientState: SECRET, subscriptionId };
  for (let index = 0; index < 128; index++) {
    assert.equal((await sendGraph(relay, id, [change])).status, 202);
  }
  const excess = await sendGraph(relay, id, [change]);
  assert.equal(excess.status, 503);
  assert.deepEqual(await excess.json(), { error: "queue_full" });

  const connection = await connect(t, relay);
  const eventIds = new Set();
  for (let index = 0; index < 128; index++) {
    const event = await connection.next();
    assert.deepEqual(event, { type: "event", id: event.id, routeId: id });
    eventIds.add(event.id);
  }
  assert.equal(eventIds.size, 128);
  await probe(relay, connection);
  await disconnect(connection.socket);
});
