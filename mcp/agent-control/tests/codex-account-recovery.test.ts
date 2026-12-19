import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityMonitor } from "../src/activity/monitor.js";
import { cliQueueState } from "../src/adapters/attached-cli-bridge.js";
import { CodexAppServerClient } from "../src/adapters/codex-thread-adapter.js";
import { readCodexSession } from "../src/adapters/codex-session.js";
import { createDefaultAdapterRegistry } from "../src/adapters/registry.js";
import { AgentController } from "../src/core/controller.js";
import { supervisorState } from "../src/core/agent-conversation-identity.js";
import { SqliteStore } from "../src/storage/sqlite-store.js";
import { attachWorkerTool } from "../src/tools/attach.js";
import { handleTool } from "../src/tools/handlers.js";
import { workerLaunchSchema } from "../src/tools/schemas.js";
import { CodexQuotaRecovery, hasRecoveredQuota } from "../src/usage/codex-recovery.js";

const id = "11111111-1234-4234-8989-000000000001";
const turn = "turn-out-of-quota";
const error = { codex_error_info: "usage_limit_exceeded" };
const indexError = { codexErrorInfo: "usageLimitExceeded" };
const now = Date.now();
const window = (usedPercent: number) => ({ usedPercent, resetsAt: Math.floor(now / 1000) + 3600 });
const quota = (used: number) => ({ rateLimitsByLimitId: { codex: { primary: window(used), secondary: window(23),
  credits: { hasCredits: false, unlimited: false } } } });

it("requires fresh positive capacity for the exhausted bucket, including the team credit fallback", () => {
  const failure = { at: now, turn, bucket: "premium", exhaustedWindows: ["codex/primary"] };
  expect(hasRecoveredQuota(quota(34), failure)).toBe(true);
  expect(hasRecoveredQuota(quota(100), failure)).toBe(false);
  expect(hasRecoveredQuota(quota(1), failure, now + 7200_000)).toBe(false);
  expect(hasRecoveredQuota(quota(1), { ...failure, exhaustedWindows: [] })).toBe(false);
  expect(hasRecoveredQuota({}, failure)).toBe(false);
  expect(hasRecoveredQuota({ rateLimits: { primary: window(1), secondary: window(100) } }, failure)).toBe(false);
  expect(hasRecoveredQuota({ rateLimits: { primary: window(1), spendControlReached: true } }, failure)).toBe(false);
  expect(hasRecoveredQuota({ rateLimits: { primary: window(1), rateLimitReachedType: "blocked" } }, failure)).toBe(false);
});

describe.skipIf(process.platform === "win32")("local Codex accounts and quota recovery", () => {
  let root: string, secondary: string, path: string, store: SqliteStore, controller: AgentController;
  let index: Database.Database, history: Database.Database;
  const row = (type: string, payload: unknown) => JSON.stringify({ type, payload, timestamp: new Date().toISOString() }) + "\n";
  const setAccount = (used: number, user = "owner", workspace = "work") =>
    writeFileSync(join(secondary, "account"), JSON.stringify({ user, workspace, quota: quota(used) }));
  const calls = () => existsSync(join(root, "calls")) ? readFileSync(join(root, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
  const watcher = () => new CodexQuotaRecovery(store, controller, now - 60_000);

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "codex-accounts-")));
    secondary = join(root, "work");
    mkdirSync(join(root, ".codex"));
    mkdirSync(join(secondary, "sessions"), { recursive: true });
    vi.stubEnv("HOME", root); vi.stubEnv("CODEX_HOME", undefined);
    vi.stubEnv("AGENT_CONTROL_DESKTOP_CLI_HOME", undefined);
    vi.stubEnv("AGENT_CONTROL_HOME", root); vi.stubEnv("AGENT_CONTROL_DB", join(root, "controller.sqlite"));
    vi.stubEnv("AGENT_CONTROL_ADMIN_KEY", "test"); vi.stubEnv("CODEX_INTERNAL_ORIGINATOR_OVERRIDE", "Codex Desktop");
    vi.stubEnv("OPENAI_API_KEY", "must-not-be-inherited"); vi.stubEnv("CODEX_THREAD_ID", undefined);
    vi.stubEnv("AGENT_CONTROL_CODEX_CLI_BIN", join(root, "codex"));
    writeFileSync(join(root, "codex-cli-profiles.json"), JSON.stringify({ version: 1, profiles: [{ id: "team", home: secondary, label: "Office" }] }));
    setAccount(100);
    path = join(secondary, "sessions", "rollout-" + id + ".jsonl");
    writeFileSync(path, row("session_meta", { id, source: "exec", originator: "Codex Desktop", thread_source: "user", cwd: root,
      creator_user_id: "owner", creator_account_id: "work", model_provider: "openai" }) +
      row("event_msg", { type: "task_started", turn_id: turn }) +
      row("turn_context", { model: "original", effort: "high", approval_policy: "never", sandbox_policy: { type: "read-only" } }) +
      row("event_msg", { type: "token_count", rate_limits: { limit_id: "codex", primary: { used_percent: 100 } } }) +
      row("event_msg", { type: "token_count", rate_limits: { limit_id: "premium", rate_limit_reached_type: "workspace_member_credits_depleted" } }) +
      row("event_msg", { type: "task_complete", turn_id: turn, error }));
    index = new Database(join(secondary, "state_5.sqlite"));
    index.exec("create table threads(id,source,originator,thread_source,model,cwd,rollout_path,updated_at,archived)");
    index.prepare("insert into threads values (?,'exec','Codex Desktop','user','original',?,?,unixepoch(),0)").run(id, root, path);
    history = new Database(join(secondary, "thread_history_1.sqlite"));
    history.exec("create table thread_turns(thread_id,turn_id,rollout_ordinal,status,error_json,started_at,completed_at)");
    history.prepare("insert into thread_turns values (?,?,1,'failed',?,unixepoch(),unixepoch())").run(id, turn, JSON.stringify(indexError));
    writeFileSync(join(root, "codex"), `#!/usr/bin/env node
const fs = require("node:fs"), {join} = require("node:path"), env = process.env;
const print = row => console.log(JSON.stringify(row));
const home = env.CODEX_HOME;
const read = () => JSON.parse(fs.readFileSync(join(home, "account"), "utf8"));
if (process.argv[2] === "app-server") {
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const {id, method} = JSON.parse(line);
    if (id == null) return;
    const owner = read();
    print({id,result:method === "account/read" ? { account:{type:"chatgpt",planType:"team"},userId:owner.user,
      workspaceRouting:{chatgptAccountId:owner.workspace,backendOrigin:"https://chatgpt.com"} }
      : method === "account/rateLimits/read" ? owner.quota : {}});
  });
} else {
  const args = process.argv.slice(2);
  const thread_id = "${id}";
  const text = fs.readFileSync(0, "utf8");
  fs.appendFileSync(join(env.HOME, "calls"), JSON.stringify({ args, home, inherited: !!(env.OPENAI_API_KEY || env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE) })+"\\n");
  print({type:"thread.started", thread_id});
  if (!args.includes("resume")) { print({type:"turn.failed", error:{message:"limit"}}); process.exitCode = 1; }
  else {
    fs.appendFileSync(join(home, "sessions", "rollout-"+thread_id+".jsonl"),
      JSON.stringify({type:"event_msg",payload:{type:"task_started",turn_id:"next"}})+"\\n"+
      JSON.stringify({type:"event_msg",payload:{type:"task_complete",turn_id:"next"}})+"\\n");
    print({type:"turn.completed"});
  }
}`, { mode: 0o700 });
    store = new SqliteStore(join(root, "controller.sqlite"));
    controller = new AgentController(store, createDefaultAdapterRegistry());
  });
  afterEach(async () => {
    await controller.dispose(); store.close(); history.close(); index.close();
    vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { force: true, recursive: true });
  });

  it("locates a Desktop-tagged user exec, scopes observation, and refuses the other account", async () => {
    const list = await handleTool(controller, "codex_accounts", {});
    expect(list).toMatchObject({ accounts: [{ id: "team", label: "Office" }, { id: "default" }] });
    expect(JSON.stringify(list)).not.toContain(root);
    expect(readCodexSession(id)).toBeNull();
    await expect(attachWorkerTool(controller, { thread_id: id, codex_account: "default" })).rejects.toThrow("does not contain");
    const result = await attachWorkerTool(controller, { thread_id: id });
    expect(result).toMatchObject({ agent: { status: "failed", model: "original" },
      control: { codex_account: "team", state: "cli_bridge" }, capabilities: { resume: true } });
    expect(JSON.stringify(result)).not.toContain("must-not-be-inherited");
    const items = (await new ActivityMonitor(store).snapshot()).items.filter(item => item.id.endsWith(id));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ source: "codex-cli", codexProfile: "Office", state: "failed" });
    await expect(attachWorkerTool(controller, { run_id: result.run_id, thread_id: id, codex_account: "default" })).rejects.toThrow("cannot change");
    expect(calls()).toEqual([]);
  });

  it("continues an externally started exec exactly once after a restart without switching owner, model or permissions", async () => {
    await watcher().check();
    setAccount(1, "other");
    await watcher().check();
    setAccount(1, "owner", "other-workspace");
    await watcher().check();
    expect(cliQueueState(id).pending).toBe(0);
    setAccount(15);
    await Promise.all([watcher().check(), watcher().check()]);
    await vi.waitFor(() => {
      expect(cliQueueState(id).pending).toBe(0);
      expect(calls()).toHaveLength(1);
    }, { timeout: 5000 });
    expect(calls()[0]).toMatchObject({ home: secondary, inherited: false,
      args: expect.arrayContaining(["--model", "original", "resume", id, "read-only", 'model_reasoning_effort="high"']) });
    await watcher().check();
    expect(calls()).toHaveLength(1);
    expect(readCodexSession(id, secondary)?.status).toBe("completed");
  }, 12_000);

  it("launches a managed CLI worker on a named account, then recovers the same supervisor session", async () => {
    const input = workerLaunchSchema.parse({ codex_account: "team", title: "Work", repo_dir: root, model: "original",
      sandbox: "read_only", reasoning_effort: "high", prompt: "test", watch: false });
    const result = await handleTool(controller, "worker_launch", input) as { agent_id: string; backend: string };
    expect(result.backend).toBe("codex-cli");
    const agent = () => controller.getAgent(result.agent_id);
    await vi.waitFor(() => expect(supervisorState(agent())?.status).toBe("failed"), { timeout: 4000 });
    await controller.refreshAgentStatus(result.agent_id);
    await watcher().check();
    expect(calls()).toHaveLength(1);
    setAccount(13);
    await watcher().check();
    await vi.waitFor(() => expect(supervisorState(agent())?.status).toBe("completed"), { timeout: 5000 });
    expect(calls()).toHaveLength(2);
    expect(calls().every(call => !call.inherited && call.home === secondary)).toBe(true);
    expect(calls()[1].args).toEqual(expect.arrayContaining(["--model", "original", "resume", id]));
  }, 12_000);

  it("recovers an attached session through the original queue, including its cancellation fence", async () => {
    const attached = await attachWorkerTool(controller, { thread_id: id });
    setAccount(2);
    await watcher().check();
    await vi.waitFor(() => {
      expect(cliQueueState(id).pending).toBe(0);
      expect(calls()).toHaveLength(1);
    }, { timeout: 5000 });
    expect((await controller.refreshAgentStatus(attached.agent.agent_id)).status).toBe("completed");
    expect(calls()[0].args).toEqual(expect.arrayContaining(["--model", "original", "resume", id]));
  }, 10_000);

  it("checks the live Desktop socket owner and latest failed turn before continuing without a CLI writer", async () => {
    vi.stubEnv("CODEX_HOME", secondary);
    index.prepare("update threads set source='vscode'").run();
    writeFileSync(path, readFileSync(path, "utf8").replace('"source":"exec"', '"source":"vscode"'));
    let latest = "another-turn", reads = 0, changed = true;
    vi.spyOn(CodexAppServerClient.prototype, "initialize").mockResolvedValue();
    const rpc = vi.spyOn(CodexAppServerClient.prototype, "requestConnected").mockImplementation(async method => {
      if (method === "account/read") {
        reads++;
        return { account: { type: "chatgpt", planType: "team" }, userId: changed && reads === 3 ? "switched" : "owner",
          workspaceRouting: { chatgptAccountId: "work", backendOrigin: "https://chatgpt.com" } };
      }
      if (method === "account/rateLimits/read") return quota(0);
      if (method === "thread/read") return { thread: { id, source: "vscode", cwd: root, path,
        modelProvider: "openai", model: "original", status: { type: "idle" }, canAcceptDirectInput: true } };
      if (method === "thread/turns/list") return { data: [{ id: latest, status: "failed" }] };
      if (method === "turn/start") return { turn: { id: "accepted" } };
      throw new Error("Unexpected RPC");
    });
    const dispatches = () => rpc.mock.calls.filter(([method]) => method === "turn/start");
    await watcher().check();
    expect(reads).toBe(3);
    changed = false;
    await watcher().check();
    expect(dispatches()).toHaveLength(0);
    latest = turn;
    await watcher().check();
    await watcher().check();
    expect(dispatches()).toEqual([["turn/start", expect.objectContaining({ threadId: id, model: "original", effort: "high" })]]);
    expect(calls()).toEqual([]);
  });

  it("rejects ambiguous local UUIDs, removed account bindings, and arbitrary paths", async () => {
    const duplicate = join(root, "duplicate");
    mkdirSync(join(duplicate, "sessions"), { recursive: true });
    writeFileSync(join(duplicate, "sessions", "rollout-" + id + ".jsonl"), readFileSync(path));
    writeFileSync(join(root, "codex-cli-profiles.json"), JSON.stringify({ version: 1, profiles: [{ id: "team", home: secondary }, { id: "copy", home: duplicate }] }));
    await expect(attachWorkerTool(controller, { thread_id: id })).rejects.toThrow("Multiple local accounts");
    const a = await attachWorkerTool(controller, { thread_id: id, codex_account: "team" });
    writeFileSync(join(root, "codex-cli-profiles.json"), JSON.stringify({ version: 1, profiles: [] }));
    await expect(attachWorkerTool(controller, { thread_id: id, run_id: a.run_id })).rejects.toThrow("Unknown or unavailable");
    expect(workerLaunchSchema.safeParse({ title: "Work", prompt: "test", codex_account: secondary }).success).toBe(false);
  });

  it.each(["turn_aborted", "task_started", "task_complete", "other_failure"])("ignores quota history after %s", async kind => {
    const event = kind === "other_failure" ? { type: "task_complete", error: { codex_error_info: "other", message: "usage limit exceeded" } } : { type: kind };
    appendFileSync(path, row("event_msg", { ...event, turn_id: turn }));
    setAccount(0);
    await watcher().check();
    expect(cliQueueState(id).pending).toBe(0);
    expect(calls()).toEqual([]);
  });

  it("leaves already failed historical tasks alone on first activation", async () => {
    setAccount(0);
    await new CodexQuotaRecovery(store, controller, Date.now() + 1).check();
    expect(cliQueueState(id).pending).toBe(0);
  });

  it("honours manual pauses even when quota has recovered", async () => {
    const attached = await attachWorkerTool(controller, { thread_id: id, codex_account: "team" });
    await controller.stopAgent(attached.agent.agent_id, "interrupt");
    setAccount(0);
    await watcher().check();
    expect(cliQueueState(id).pending).toBe(0);
    expect(calls()).toEqual([]);
  });
});
