import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { ActivityMonitor } from "../src/activity/monitor.js";
import { CodexAppServerClient } from "../src/adapters/codex-thread-adapter.js";
import { activeCodexVoiceThreads } from "../src/adapters/codex-voice-presence.js";
import { PermissionRequests } from "../src/core/permission-requests.js";
import Database from "../src/storage/database.js";
import { SqliteStore } from "../src/storage/sqlite-store.js";

it("shows only confirmed conversational voice and clears it on every observed loss", async () => {
  const home = mkdtempSync(join(tmpdir(), "agent-control-voice-"));
  vi.stubEnv("CODEX_HOME", home);
  vi.stubEnv("XDG_DATA_HOME", home);
  const activityDb = new Database(join(home, "state_1.sqlite"));
  activityDb.exec(`create table threads(id, source, cwd, rollout_path, updated_at, archived);
    insert into threads values ('voice-thread','vscode','/workspace','/absent',unixepoch(),0);`);
  activityDb.close();
  const goalDb = new Database(join(home, "goals_1.sqlite"));
  goalDb.exec("create table thread_goals(thread_id, status); insert into thread_goals values ('voice-thread','active')");
  goalDb.close();
  const statePath = join(home, "control.sqlite");
  const store = new SqliteStore(statePath);
  new PermissionRequests(store.db);
  const activity = new ActivityMonitor(store);
  const server = new WebSocketServer({ port: 0, host: "localhost" });
  let optOut: string[] = [];
  server.on("connection", socket => socket.on("message", raw => {
    const request = JSON.parse(String(raw));
    if (request.method === "initialize") optOut = request.params.capabilities.optOutNotificationMethods;
    if (request.id !== undefined) socket.send(JSON.stringify({ id: request.id, result: {} }));
  }));
  await new Promise<void>(resolve => server.once("listening", resolve));
  const client = new CodexAppServerClient(`ws://localhost:${(server.address() as AddressInfo).port}`, undefined, undefined, statePath);
  const observed = async () => (await activity.snapshot()).items.find(item => item.id === "codex:voice-thread");
  const emit = async (method: string, params: Record<string, unknown> = {}) => {
    [...server.clients][0]?.send(JSON.stringify({ method, params: { threadId: "voice-thread", ...params } }));
    // The response follows this notification on the same connection.
    await client.requestConnected("thread/loaded/list", {});
  };
  try {
    await client.initialize();
    expect(optOut).toEqual(expect.arrayContaining([
      "thread/realtime/item/started", "thread/realtime/item/completed", "thread/realtime/item/transcript/delta",
      "thread/realtime/transcript/done", "thread/realtime/outputAudio/delta"
    ]));
    expect(optOut).not.toContain("thread/realtime/started");
    expect((await observed())?.voiceActive).toBeUndefined();
    await emit("turn/started");
    await emit("thread/realtime/started", { version: "v2" });
    expect((await observed())?.voiceActive).toBeUndefined();

    await emit("thread/realtime/started", { version: "v3", realtimeSessionId: "realtime-voice" });
    expect(await observed()).toMatchObject({ voiceActive: true, goalActive: true });
    expect(activeCodexVoiceThreads(store.db, Date.now() + 16_000).has("voice-thread")).toBe(false);
    await emit("thread/realtime/error", { threadId: "unrelated" });
    expect((await observed())?.voiceActive).toBe(true);
    await emit("thread/realtime/error", { message: "Realtime transport error" });
    expect((await observed())?.voiceActive).toBeUndefined();

    await emit("thread/realtime/started", { version: "v1", realtimeSessionId: null });
    expect((await observed())?.voiceActive).toBe(true);
    await emit("thread/realtime/closed", { reason: "requested" });
    expect((await observed())?.voiceActive).toBeUndefined();

    await emit("thread/realtime/started", { version: "v3", realtimeSessionId: "another-voice" });
    expect((await observed())?.voiceActive).toBe(true);
    const closed = new Promise<void>(resolve => client.onClose(resolve));
    [...server.clients][0]?.terminate();
    await closed;
    await client.initialize();
    expect((await observed())?.voiceActive).toBeUndefined();
  } finally {
    client.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});
