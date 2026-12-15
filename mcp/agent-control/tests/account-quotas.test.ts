import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { collectCodexQuota, collectConnectedProviderQuotas, collectQuotaMeters } from "../src/usage/quotas.js";

const reset = "2026-12-17T00:00:00.000Z";
const resetMs = Date.parse(reset);

function isolateHome() {
  // Keep the full socket path within the Unix socket address length limit.
  const home = mkdtempSync("/tmp/acq-");
  vi.stubEnv("HOME", home);
  return home;
}

async function serveQuotas(routes: Record<string, unknown>, observePath?: (path: string) => void, catalogFailure?: number) {
  const server = createServer((request, response) => {
    if (request.url) observePath?.(request.url);
    if (catalogFailure && request.url === "/api/quota/providers") {
      response.writeHead(catalogFailure).end();
      return;
    }
    if (request.method !== "GET" || !request.url || !Object.hasOwn(routes, request.url)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(routes[request.url]));
  }).listen(0, "localhost");
  await once(server, "listening");
  vi.stubEnv("AGENT_CONTROL_OPENCHAMBER_PORT", String((server.address() as AddressInfo).port));
  return server;
}

function serveGoQuota(data: unknown) {
  return serveQuotas({ "/api/experimental/usage/limits": { data } });
}

afterEach(() => vi.unstubAllEnvs());

const chatgptAccount = { type: "chatgpt", planType: "pro", email: "private@example.test" };

async function serveCodexAccountUpdate(nextAccount: typeof chatgptAccount,
  update: { authMode: string | null; planType: string | null } = { authMode: "chatgpt", planType: "pro" }) {
  const home = isolateHome();
  const directory = join(home, ".codex/app-server-control");
  mkdirSync(directory, { recursive: true });
  const socketServer = createServer().listen(join(directory, "app-server-control.sock"));
  const websocket = new WebSocketServer({ server: socketServer });
  websocket.on("connection", client => {
    let account = chatgptAccount;
    client.on("message", raw => {
      const { id, method, params } = JSON.parse(String(raw));
      if (id === undefined) return;
      const primary = { usedPercent: 0, windowDurationMins: 300, resetsAt: resetMs / 1000 };
      const results: Record<string, unknown> = {
        initialize: {},
        "account/read": params?.refreshToken === false ? { account } : {},
        "account/rateLimits/read": {
          rateLimits: { primary: { ...primary, usedPercent: 99 } },
          rateLimitsByLimitId: { codex: { primary, secondary: { usedPercent: 45, windowDurationMins: 10_080, resetsAt: resetMs / 1000 } } }
        }
      };
      if (method === "account/rateLimits/read") {
        account = nextAccount;
        client.send(JSON.stringify({ method: "account/updated", params: update }));
      }
      client.send(JSON.stringify({ id, result: results[method] }));
    });
  });
  await once(socketServer, "listening");
  return async () => {
    for (const client of websocket.clients) client.terminate();
    await new Promise<void>(resolve => socketServer.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  };
}

it.runIf(process.platform !== "win32")("accepts a late update for the same Codex account and keeps account identifiers private", async () => {
  const closeSocket = await serveCodexAccountUpdate(chatgptAccount);
  const goServer = await serveGoQuota({ workspace: { id: "private-workspace" },
    go: { rolling: { percent: 35.5, resetsAt: resetMs }, weekly: { resetsAt: resetMs } }, budgets: [] });
  try {
    const quotas = await collectQuotaMeters();
    expect(quotas).toMatchObject([
      { provider: "openai", status: "available", plan: "Pro", windows: [
        { label: "5-hour", unit: "%", percent: 0, percentKind: "used", resetsAt: reset },
        { label: "Weekly", unit: "%", percent: 45, percentKind: "used", resetsAt: reset }
      ] },
      { provider: "opencode-go", status: "partial", windows: [
        { label: "5-hour rolling", unit: "%", percent: 35.5, percentKind: "used", resetsAt: reset },
        { label: "Weekly", unit: "%", resetsAt: reset }
      ] },
      { provider: "github-copilot", status: "unavailable", windows: [] }
    ]);
    expect(quotas[1].windows[1]).not.toHaveProperty("percent");
    expect(JSON.stringify(quotas)).not.toContain("private");
  } finally {
    await closeSocket();
    await new Promise<void>(resolve => goServer.close(() => resolve()));
  }
});

it.skipIf(process.platform === "win32").each([
  { change: "the active owner changes on the same plan", account: { ...chatgptAccount, email: "other-private@example.test" },
    update: { authMode: "chatgpt", planType: "pro" } },
  { change: "the active plan changes", account: { ...chatgptAccount, planType: "plus" },
    update: { authMode: "chatgpt", planType: "plus" } },
  { change: "a signout occurs before the same owner is restored", account: chatgptAccount,
    update: { authMode: null, planType: null } }
])("discards quota results when $change", async ({ account, update }) => {
  const closeSocket = await serveCodexAccountUpdate(account, update);
  try {
    expect(await collectCodexQuota()).toMatchObject({
      provider: "openai", status: "unavailable", windows: [], note: expect.stringContaining("account changed")
    });
  } finally {
    await closeSocket();
  }
});

it.runIf(process.platform !== "win32")("reports a disconnected socket and a signed-out workspace without counters", async () => {
  const home = isolateHome();
  const goServer = await serveGoQuota(null);
  try {
    const [codex, go] = await collectQuotaMeters();
    expect(codex).toMatchObject({ status: "unavailable", windows: [], note: expect.stringContaining("socket") });
    expect(go).toMatchObject({ status: "unavailable", windows: [], note: expect.stringContaining("no signed-in Console workspace") });
  } finally {
    await new Promise<void>(resolve => goServer.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  }
});

it("reads the active OpenChamber providers, preserving partial fields without mixing Go workspaces", async () => {
  const copilot = "github-copilot";
  const go = "opencode-go";
  const server = await serveQuotas({
    "/api/quota/providers": { providers: [copilot, go, "github-copilot-addon", copilot, "codex", "claude"] },
    "/api/quota/github-copilot": {
      providerId: copilot, ok: true, configured: true, planLabel: "Copilot Business",
      usage: { windows: { premium_interactions: { usedPercent: null, remainingPercent: null, creditsUsed: 39.5, resetAt: resetMs } } }
    },
    "/api/quota/opencode-go": {
      providerId: go, ok: true, configured: true, accountLabel: "private OpenCode account",
      usage: { windows: {
        weekly: { usedPercent: 0, remainingPercent: 100, resetAt: resetMs },
        monthly: { remainingPercent: 0, resetAt: reset },
        credits_balance: { valueLabel: "$50" }
      } }
    },
    "/api/quota/claude": {
      providerId: "claude", ok: true, configured: true,
      usage: { windows: { "5h": { usedPercent: 12, resetAt: reset } } }
    },
    "/api/quota/codex": {
      providerId: "codex", ok: true, configured: true, usage: { windows: { "5h": { usedPercent: 10, resetAt: resetMs } } }
    },
    "/api/quota/github-copilot-addon": {
      providerId: "github-copilot-addon", ok: true, configured: true,
      usage: { windows: { premium_interactions: { usedPercent: 20, resetAt: resetMs } } }
    },
    "/api/experimental/usage/limits": { data: { workspace: {}, go: { rolling: { percent: 45, resetsAt: resetMs } } } }
  });
  try {
    const meters = await collectConnectedProviderQuotas();
    expect(meters).toMatchObject([
      { provider: go, source: "OpenChamber GET /api/quota/opencode-go", accountLabel: "Active OpenChamber connection",
        note: expect.stringContaining("5-hour"), status: "partial", windows: [
          { label: "Weekly", percent: 100, percentKind: "remaining", resetsAt: reset },
          { label: "Monthly", percent: 0, percentKind: "remaining", resetsAt: reset }
        ] },
      { provider: copilot, source: "OpenChamber GET /api/quota/github-copilot", accountLabel: "Active OpenChamber connection",
        plan: "Business", status: "partial", windows: [{ label: "AI Credits", unit: "AI credits", used: 39.5, resetsAt: reset }] },
      { provider: "claude", providerLabel: "Claude", status: "available", windows: [
        { label: "5-hour", unit: "%", percent: 12, percentKind: "used", resetsAt: reset }
      ] }
    ]);
    const visible = JSON.parse(JSON.stringify(meters));
    expect(visible[1].windows[0]).not.toHaveProperty("percent");
    expect(visible[1].windows[0]).not.toHaveProperty("limit");
    expect(JSON.stringify(visible)).not.toContain("private");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it.each([true, false])("does not read the Console fallback when OpenChamber lists Go and reports ok=%s without windows", async ok => {
  const go = "opencode-go";
  const paths: string[] = [];
  const server = await serveQuotas({
    "/api/quota/providers": { providers: [go] },
    "/api/quota/opencode-go": { providerId: go, ok, configured: true, usage: { windows: {} } },
    "/api/experimental/usage/limits": { data: { workspace: {}, go: { rolling: { percent: 45, resetsAt: resetMs } } } }
  }, path => paths.push(path));
  try {
    const [quota] = await collectConnectedProviderQuotas();
    expect(quota).toMatchObject({ provider: go, source: "OpenChamber GET /api/quota/opencode-go", status: "unavailable", windows: [] });
    expect(paths).not.toContain("/api/experimental/usage/limits");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it("keeps a catalog outage unavailable instead of using a different Console workspace", async () => {
  const paths: string[] = [];
  const server = await serveQuotas({
    "/api/experimental/usage/limits": { data: { workspace: {}, go: { rolling: { percent: 45, resetsAt: resetMs } } } }
  }, path => paths.push(path), 503);
  try {
    const [go] = await collectConnectedProviderQuotas();
    expect(go).toMatchObject({ provider: "opencode-go", source: "OpenChamber GET /api/quota/opencode-go", status: "unavailable", windows: [] });
    expect(paths).toEqual(["/api/quota/providers"]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
