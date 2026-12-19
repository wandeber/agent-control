import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ActivityMonitor } from "../src/activity/monitor.js";
import { PermissionRequests } from "../src/core/permission-requests.js";
import Database from "../src/storage/database.js";
import { SqliteStore } from "../src/storage/sqlite-store.js";

let root: string;
let openCodePath: string;
let store: SqliteStore;
let monitor: ActivityMonitor;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "office-tasks-"));
  openCodePath = join(root, "opencode.db");
  vi.stubEnv("CODEX_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", join(root, "absent"));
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

it("shows only the acknowledged Codex checklist for its thread and follows updates and clears", async () => {
  const directory = join(root, "sessions");
  mkdirSync(directory);
  const desktop = join(directory, "desktop.jsonl");
  const cli = join(directory, "cli.jsonl");
  const state = new Database(join(root, "state_5.sqlite"));
  state.exec("create table threads (id text primary key, source text, cwd text, rollout_path text, updated_at integer, archived integer)");
  for (const [id, source, path] of [["desktop", "vscode", desktop], ["cli", "cli", cli]]) {
    state.prepare("insert into threads values (?, ?, ?, ?, ?, 0)").run(id, source, root, path, Math.floor(Date.now() / 1000));
    writeFileSync(path, JSON.stringify({ type: "session_meta", payload: { id } }) + "\n");
  }
  state.close();
  const run = store.createRun({ title: "Test assignment" });
  store.createAgent({ runId: run.run_id, backend: "codex-thread", title: "Desktop", status: "running",
    backendHandle: { thread_id: "desktop" } });
  const task = { step: "Check thread identity", status: "in_progress" };
  function update(path: string, id: string, plan: unknown[], success = true) {
    for (const payload of [
      { type: "function_call", name: "update_plan", call_id: id, arguments: JSON.stringify({ plan, explanation: "Private details" }) },
      { type: "function_call_output", call_id: id, output: success ? "Plan updated" : "Tool failed" },
    ]) appendFileSync(path, JSON.stringify({ type: "response_item", payload }) + "\n");
  }
  update(desktop, "draft", [task]);
  update(cli, "independent", [{ step: "CLI task", status: "pending" }]);
  const before = await monitor.snapshot();
  expect(before.items.find(item => item.id === "codex:desktop")?.tasks).toEqual([{ text: task.step, status: "inProgress" }]);
  expect(before.items.find(item => item.id === "codex:cli")?.tasks).toEqual([{ text: "CLI task", status: "pending" }]);
  expect(JSON.stringify(before)).not.toContain("Private details");

  update(desktop, "done", [{ ...task, status: "completed" }]);
  update(desktop, "failed", [{ step: "Failed list", status: "pending" }], false);
  expect((await monitor.snapshot()).items.find(item => item.id === "codex:desktop")?.tasks)
    .toEqual([{ text: task.step, status: "completed" }]);

  update(desktop, "clear", []);
  expect((await monitor.snapshot()).items.find(item => item.id === "codex:desktop")?.tasks).toEqual([]);
});

it("uses the last completed OpenCode 2 task tool before the session's revert boundary", async () => {
  const db = new Database(openCodePath);
  try {
    db.exec(`create table session_v2 (id text primary key, parent_id text, directory text, title text, model text,
      metadata text, time_updated integer, time_idle integer, time_busy integer, time_suspended integer, idle_outcome text,
      time_archived integer, revert text);
      create table session_message (id text primary key, session_id text, data text, time_updated integer, seq integer, type text);
      create table session_part (message_id text, session_id text, ordinal integer, type text, data text);`);
    db.prepare("insert into session_v2 (id, directory, title, time_updated) values ('ses_tasks', ?, 'Tasks', ?)").run(root, Date.now());
    db.prepare("insert into session_v2 (id, directory, title, time_updated) values ('ses_other', ?, 'Other', ?)").run(root, Date.now());
    const task = { content: "Review build", status: "in_progress" };
    const tool = (todos: unknown[], status = "completed") => ({ type: "tool", name: "todowrite", state: { status, input: { todos } } });
    db.prepare("insert into session_message values ('msg_original', 'ses_tasks', ?, ?, 1, 'assistant')")
      .run(JSON.stringify({ content: [tool([task])] }), Date.now());
    const snapshot = () => monitor.snapshot();
    expect((await snapshot()).items.find(item => item.id === "openchamber:ses_tasks")?.tasks)
      .toEqual([{ text: task.content, status: "inProgress" }]);

    db.prepare("insert into session_message values ('msg_current', 'ses_tasks', '{}', ?, 2, 'assistant')").run(Date.now());
    const addPart = db.prepare("insert into session_part values ('msg_current', 'ses_tasks', ?, 'tool', ?)");
    addPart.run(0, JSON.stringify(tool([{ ...task, status: "completed" }])));
    addPart.run(1, JSON.stringify(tool([], "error")));
    const completed = await snapshot();
    expect(completed.items.find(item => item.id === "openchamber:ses_tasks")?.tasks)
      .toEqual([{ text: task.content, status: "completed" }]);
    expect(completed.items.find(item => item.id === "openchamber:ses_other")?.tasks).toBeUndefined();

    db.exec(`update session_v2 set revert='{"messageID":"msg_current"}' where id='ses_tasks'`);
    expect((await snapshot()).items.find(item => item.id === "openchamber:ses_tasks")?.tasks)
      .toEqual([{ text: task.content, status: "inProgress" }]);
  } finally { db.close(); }
});

it("reads OpenCode 1 tasks in their native position order", async () => {
  const db = new Database(openCodePath);
  try {
    db.exec(`create table session (id text primary key, parent_id text, directory text, title text, model text,
      time_updated integer, time_archived integer);
      create table message (id text, session_id text, data text, time_updated integer, time_created integer);
      create table todo (session_id text, content text, status text, position integer);
      insert into todo values ('ses_legacy', 'Publish', 'pending', 1), ('ses_legacy', 'Review', 'completed', 0);`);
    db.prepare("insert into session (id, directory, title, time_updated) values ('ses_legacy', ?, 'Legacy', ?)").run(root, Date.now());
    expect((await monitor.snapshot()).items.find(item => item.id === "openchamber:ses_legacy")?.tasks)
      .toEqual([{ text: "Review", status: "completed" }, { text: "Publish", status: "pending" }]);
  } finally { db.close(); }
});
