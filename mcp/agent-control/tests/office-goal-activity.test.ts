import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ActivityMonitor } from "../src/activity/monitor.js";
import { PermissionRequests } from "../src/core/permission-requests.js";
import Database from "../src/storage/database.js";
import { SqliteStore } from "../src/storage/sqlite-store.js";

let root: string;
let store: SqliteStore;
let monitor: ActivityMonitor;
let openCodePath: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "office-goals-"));
  openCodePath = join(root, "opencode.db");
  vi.stubEnv("CODEX_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", join(root, "missing-pi-sessions"));
  vi.stubEnv("AGENT_CONTROL_OPENCODE_DB", openCodePath);
  vi.stubEnv("AGENT_CONTROL_OPENCHAMBER_PORT", "0");
  store = new SqliteStore(join(root, "control.sqlite"));
  new PermissionRequests(store.db);
  monitor = new ActivityMonitor(store);
});

afterEach(() => {
  store.close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("reports an agent's own registered Goal independently of ordinary work", async () => {
  const run = store.createRun({ title: "Office assignment" });
  const agent = store.createAgent({ runId: run.run_id, backend: "pi-rpc", title: "Working", status: "running" });
  const goal = store.createGoal({ agentId: agent.agent_id, objective: "Private objective" });
  const working = store.createAgent({ runId: run.run_id, backend: "manual", title: "Also working", status: "running" });

  const active = await monitor.snapshot();
  expect(active.items.find(item => item.agentId === agent.agent_id)?.goalActive).toBe(true);
  expect(active.items.find(item => item.agentId === working.agent_id)).toMatchObject({ state: "working" });
  expect(active.items.find(item => item.agentId === working.agent_id)?.goalActive).toBeUndefined();
  expect(JSON.stringify(active)).not.toContain("Private objective");

  store.updateGoal(goal.goal_id, "continue");
  expect((await monitor.snapshot()).items.find(item => item.agentId === agent.agent_id)?.goalActive).toBe(true);
  store.updateGoal(goal.goal_id, "complete");
  expect((await monitor.snapshot()).items.find(item => item.agentId === agent.agent_id)?.goalActive).toBeUndefined();
});

it("uses the current Codex Goal store for Desktop and CLI across managed and external observations", async () => {
  const state = new Database(join(root, "state_5.sqlite"));
  const seconds = Math.floor(Date.now() / 1000);
  state.exec(`create table threads (id text primary key, source text, cwd text, rollout_path text, updated_at integer, archived integer);
    create table thread_goals (thread_id text primary key, objective text, status text);
    insert into thread_goals values ('desktop', 'Legacy objective', 'active');`);
  const addThread = state.prepare("insert into threads values (?, ?, ?, '', ?, 0)");
  addThread.run("desktop", "vscode", root, seconds);
  addThread.run("cli", "cli", root, seconds);
  state.close();

  const run = store.createRun({ title: "Managed Desktop" });
  const agent = store.createAgent({ runId: run.run_id, backend: "codex-thread", title: "Desktop", status: "running",
    backendHandle: { thread_id: "desktop" } });
  const legacy = await monitor.snapshot();
  expect(legacy.items.find(item => item.id === "codex:desktop")).toMatchObject({ source: "codex", agentId: agent.agent_id, goalActive: true });

  const goals = new Database(join(root, "goals_1.sqlite"));
  try {
    goals.exec(`create table thread_goals (thread_id text primary key, objective text, status text);
      insert into thread_goals values ('desktop', 'Desktop objective', 'paused'), ('cli', 'CLI objective', 'active');`);
    const active = await monitor.snapshot();
    expect(active.items.find(item => item.id === "codex:desktop")?.goalActive).toBeUndefined();
    expect(active.items.find(item => item.id === "codex:cli")).toMatchObject({ source: "codex-cli", goalActive: true });
    expect(JSON.stringify(active)).not.toContain("CLI objective");

    goals.exec("update thread_goals set status='complete' where thread_id='cli'");
    expect((await monitor.snapshot()).items.find(item => item.id === "codex:cli")?.goalActive).toBeUndefined();
  } finally { goals.close(); }
});

it("tracks OpenChamber and OpenCode native Goals by session through pause and completion", async () => {
  const db = new Database(openCodePath);
  try {
    db.exec(`create table session_v2 (id text primary key, parent_id text, directory text, title text, model text,
      metadata text, time_updated integer, time_idle integer, time_busy integer, time_suspended integer, idle_outcome text, time_archived integer);
      create table session_message (session_id text, data text, time_updated integer, seq integer, type text);
      create table kv (key text primary key, value text);`);
    const addSession = db.prepare("insert into session_v2(id, directory, title, metadata, time_updated) values (?, ?, ?, ?, ?)");
    addSession.run("ses_chamber", root, "OpenChamber", '{"openchamber":{"goal":{"status":"active","objective":"Private OpenChamber Goal"}}}', Date.now());
    addSession.run("ses_native", root, "OpenCode", null, Date.now());
    const key = "plugin:006f00700065006e0063006f00640065002e0067006f0061006c:session:ses_native";
    db.prepare("insert into kv values (?, ?)").run(key, '{"status":"active","objective":"Private native OpenCode Goal"}');
    const run = store.createRun({ title: "Managed OpenChamber" });
    const agent = store.createAgent({ runId: run.run_id, backend: "opencode-server", title: "OpenChamber", status: "running",
      backendHandle: { sessionId: "ses_chamber" } });

    const snapshot = await monitor.snapshot();
    expect(snapshot.items.find(item => item.id === "openchamber:ses_chamber")).toMatchObject({ agentId: agent.agent_id, goalActive: true });
    expect(snapshot.items.find(item => item.id === "openchamber:ses_native")?.goalActive).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain("Private");

    db.exec(`update session_v2 set metadata=json_set(metadata,'$.openchamber.goal.status','paused') where id='ses_chamber';
      update kv set value=json_set(value,'$.status','complete');`);
    const stopped = await monitor.snapshot();
    expect(stopped.items.find(item => item.id === "openchamber:ses_chamber")?.goalActive).toBeUndefined();
    expect(stopped.items.find(item => item.id === "openchamber:ses_native")?.goalActive).toBeUndefined();
  } finally { db.close(); }
});
