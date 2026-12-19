import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { startControlServer } from "../src/control-server.js";
import { LocalCredentialStore } from "../src/core/local-credential-store.js";
import { MicrosoftSession } from "../src/rooms/microsoft-accounts.js";
import { RelayClient } from "../src/relay/client.js";
import { newConfig, provision } from "../src/relay/install.js";
import { PluginHooks } from "../src/relay/plugins.js";
import { Subscriptions } from "../src/relay/subscriptions.js";

const origin = "http://localhost:43991";
const account = { id: "c".repeat(64), label: "Studio", tenant: "organizations", clientId: randomUUID(),
  userId: "owner", refreshToken: "private-refresh" };

it.skipIf(process.platform === "win32")("keeps the setup secret private and only offers manual setup to the desktop origin", async () => {
  const root = mkdtempSync(join(tmpdir(), "relay-setup-"));
  vi.stubEnv("AGENT_CONTROL_HOME", root);
  vi.stubEnv("AGENT_CONTROL_DB", join(root, "db.sqlite"));
  const app = await startControlServer({ host: "localhost", desktop: true, uiOrigin: origin, port: 0 });
  try {
    const base = "http://localhost:" + (app.server.address() as AddressInfo).port + "/api/control/rooms/relay";
    const post = (path: string, body = {}, site = origin) => fetch(base + path, { method: "POST",
      headers: { origin: site, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/prepare", {}, "https://example.test")).status).toBe(403);
    const setup = await (await post("/prepare")).json();
    const directory = setup.command.match(/^cd '([^']+)'/)[1];
    const secret = join(directory, "relay.secret.json");
    expect(statSync(secret).mode & 0o777).toBe(0o600);
    const key = JSON.parse(readFileSync(secret, "utf8")).RELAY_KEY;
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(setup)).not.toContain(key);
    expect(JSON.parse(readFileSync(join(directory, "wrangler.json"), "utf8")).name).toBe(setup.name);
    expect((await post("/connect", { url: "https://" + setup.name + ".test.workers.dev.evil.invalid" })).status).toBe(400);
    expect((await post("/reset")).ok).toBe(true);
    expect(() => statSync(secret)).toThrow(/ENOENT/);
  } finally { await app.close(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); }
});

it("never forwards the pairing key to a Worker that fails the host challenge", async () => {
  const config = { ...newConfig(), domain: "test" };
  const sent: Request[] = [];
  const client = new RelayClient(config, async () => {}, async (url, init) => {
    sent.push(new Request(url, init));
    return Response.json({ proof: Buffer.alloc(32).toString("base64") });
  });
  await expect(client.verify()).rejects.toThrow("verify");
  expect(sent.every(request => !request.headers.has("Authorization") && !request.url.includes(config.key))).toBe(true);
});

it("does not replace another Worker or retain the deployment token", async () => {
  const config = newConfig();
  const input = { accountId: "1".repeat(32), token: "private-token".repeat(3) };
  const writes: string[] = [];
  const request: typeof fetch = async (url, init) => {
    if (init?.method !== "GET") writes.push(String(url));
    return Response.json({ success: true, result: { subdomain: "studio" } });
  };
  await expect(provision(config, input, request, new AbortController().signal, () => {})).rejects.toThrow("already in use");
  expect(writes).toEqual([]);
  expect(JSON.stringify(config)).not.toContain(input.token);
});

it.skipIf(process.platform === "win32")("binds the selected Inbox to its Graph subscription, renews it and revokes both ends", async () => {
  const root = mkdtempSync(join(tmpdir(), "relay-microsoft-"));
  const store = new LocalCredentialStore({ getBridgeGrant: () => null, getOrchestratorAction: () => null }, join(root, "credentials"));
  const id = randomUUID();
  const hooks = new Map<string, { subscriptionId?: string; secret: string }>();
  const requests: { method: string; resource?: string; notificationUrl?: string; clientState?: string; includeResourceData?: boolean }[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "login.microsoftonline.com") return Response.json({ access_token: "account-token", expires_in: 3600 });
    if (url.hostname === "graph.microsoft.com") {
      requests.push({ method: init!.method!, ...JSON.parse(String(init?.body ?? "{}")) });
      return init?.method === "DELETE" ? new Response(null, { status: 204 }) :
        Response.json({ id, expirationDateTime: new Date(Date.now() + 48 * 3600000).toISOString() });
    }
    const route = url.pathname.split("/").pop()!;
    if (init?.method === "DELETE") hooks.delete(route);
    else hooks.set(route, JSON.parse(String(init?.body)));
    return new Response(null, { status: 204 });
  };
  try {
    const config = { ...newConfig(), domain: "studio" };
    const client = new RelayClient(config, async () => {}, request);
    const session = (service: "calendar" | "teams" | "mail") => new MicrosoftSession(
      service === "teams" ? store : store.forMicrosoft(service), new AbortController().signal, request, Date.now, service);
    const subscriptions = new Subscriptions({ calendar: session("calendar"), teams: session("teams"), mail: session("mail") },
      value => store.writeRelay(value));
    store.forMicrosoft("mail").writeTeamsAccount(account);
    store.forMicrosoft("calendar").writeTeamsAccount(account);
    await expect(subscriptions.change(config, client, { service: "calendar", account: account.id }, true)).rejects.toThrow("access");
    const selection = { service: "mail", account: account.id } as const;
    await subscriptions.change(config, client, selection, true);
    const saved = store.readRelay()!;
    const watch = saved.watches[0];
    expect(requests).toEqual([expect.objectContaining({ method: "POST", resource: "me/mailFolders('Inbox')/messages",
      notificationUrl: "https://" + config.name + ".studio.workers.dev/hooks/" + watch.routeId,
      clientState: watch.secret, includeResourceData: false })]);
    expect(hooks.get(watch.routeId)).toMatchObject({ subscriptionId: id, secret: watch.secret });
    expect(JSON.stringify([...hooks.values()])).not.toContain("account-token");
    watch.expires = Date.now() + 60000;
    await subscriptions.reconcile(saved, client);
    expect(requests.at(-1)?.method).toBe("PATCH");
    expect(watch.expires).toBeGreaterThan(Date.now() + 24 * 3600000);
    await subscriptions.change(saved, client, selection, false);
    expect(requests.at(-1)?.method).toBe("DELETE");
    expect(hooks.size).toBe(0);
    expect(store.readRelay()?.watches).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("only delivers an opted-in plugin's payload to its own handler", async () => {
  const config = { ...newConfig(), domain: "test" };
  const client = new RelayClient(config, async () => {}, async () => new Response(null, { status: 204 }));
  const messages: unknown[] = [];
  const plugins = new PluginHooks([{ id: "tasks", label: "Tasks", delivery: "json",
    subscribe: async () => {}, unsubscribe: async () => {}, receive: async event => { messages.push(event); } }], () => {});
  await expect(plugins.change(config, client, { id: "unknown", enabled: true })).rejects.toThrow("Unknown");
  await plugins.change(config, client, { id: "tasks", enabled: true });
  const event = { type: "event" as const, id: randomUUID(), routeId: config.plugins[0].routeId, body: { count: 3 } };
  await plugins.deliver(config, { ...event, routeId: "f".repeat(32) });
  await plugins.deliver(config, event);
  await plugins.change(config, client, { id: "tasks", enabled: false });
  await plugins.deliver(config, event);
  expect(messages).toEqual([{ id: event.id, body: event.body }]);
});
