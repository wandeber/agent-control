import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codexChatOptions, sendCodexChat } from "../src/activity/codex-chat.js";
import type { Observation } from "../src/activity/local.js";
import { hasRolloutWriter } from "../src/adapters/cli-writer.js";

const rpc = vi.hoisted(() => vi.fn<(method: string, params: Record<string, unknown>) => unknown>());
vi.mock("../src/adapters/codex-thread-adapter.js", () => ({ CodexAppServerClient: class {
  async initialize() {}
  async requestConnected(method: string, params: Record<string, unknown>) { return rpc(method, params); }
  close() {}
} }));
vi.mock("../src/adapters/cli-writer.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/adapters/cli-writer.js")>(), hasRolloutWriter: vi.fn()
}));

const id = "01a00000-0000-7000-8000-000000000001";
const desktop: Observation = { id: `codex:${id}`, source: "codex", directory: "/workspace", state: "completed", name: "Existing thread", updatedAt: 0 };
const cli = { ...desktop, source: "codex-cli" as const };
const directThread = { id, cwd: desktop.directory, source: "vscode", originator: "Codex Desktop", modelProvider: "openai",
  model: "current", reasoningEffort: "low", status: { type: "idle" }, canAcceptDirectInput: true };
const nextModel = { id: "picker-id", model: "next", displayName: "Next", defaultReasoningEffort: "high",
  supportedReasoningEfforts: [{ reasoningEffort: "high" }, { reasoningEffort: "medium" }] };
const writes = () => rpc.mock.calls.filter(([method]) => method === "thread/resume" || method === "turn/start");

function server({ thread = directThread, afterCatalog = thread, sandbox = { type: "readOnly", networkAccess: false }, turnStatus = "completed" } = {}) {
  let listed = false;
  rpc.mockImplementation((method, params) => {
    switch (method) {
      case "thread/read": return { thread: listed ? afterCatalog : thread };
      case "model/list":
        listed = true;
        return params.cursor === "next-page" ? { data: [nextModel] }
          : { data: [{ ...nextModel, model: "hidden", hidden: true }], nextCursor: "next-page" };
      case "thread/turns/list": return { data: [{ status: turnStatus }] };
      case "thread/resume": return { thread: { ...thread, status: { type: "idle" }, canAcceptDirectInput: true }, approvalPolicy: "never", sandbox };
      case "thread/unsubscribe": return {};
      case "turn/start": return { turn: { id: "accepted-turn" } };
      default: throw new Error(`Unexpected method ${method}`);
    }
  });
}

let home: string;
function terminalCli() {
  const path = join(home, "sessions", `rollout-${id}.jsonl`);
  mkdirSync(join(home, "sessions"));
  writeFileSync(path, [
    { type: "session_meta", payload: { id, cwd: desktop.directory, model_provider: "openai", source: "exec" } },
    { type: "turn_context", payload: { model: "current", effort: "low", approval_policy: "never", sandbox_policy: { type: "read-only" } } },
    { type: "event_msg", payload: { type: "task_complete" } }
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  return { ...directThread, source: "exec", originator: "codex_exec", path, canAcceptDirectInput: false, status: { type: "notLoaded" } };
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codex-chat-"));
  vi.stubEnv("CODEX_HOME", home);
  vi.stubEnv("AGENT_CONTROL_HOME", home);
  rpc.mockReset();
  vi.mocked(hasRolloutWriter).mockReset().mockReturnValue(false);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

describe("standalone Codex chat", () => {
  it("offers the owning provider's options and sends to a directly addressable Desktop thread", async () => {
    server();
    await expect(codexChatOptions(desktop)).resolves.toEqual({ model: "current", effort: "low", models: [
      { id: "next", label: "Next", provider: "openai", efforts: ["high", "medium"], defaultEffort: "high" }
    ] });
    await sendCodexChat(desktop, { text: "Follow up", model: "next", effort: "medium" });
    expect(writes()).toEqual([["turn/start", { threadId: id, clientUserMessageId: expect.any(String),
      input: [{ type: "text", text: "Follow up", text_elements: [] }], model: "next", effort: "medium" }]]);
  });

  it("leaves an unloaded Desktop thread read-only", async () => {
    server({ thread: { ...directThread, status: { type: "notLoaded" }, canAcceptDirectInput: false } });
    await expect(codexChatOptions(desktop)).resolves.toMatchObject({ models: [], reason: expect.stringContaining("Codex Desktop") });
    await expect(sendCodexChat(desktop, { text: "Follow up" })).rejects.toThrow("Codex Desktop");
    expect(writes()).toEqual([]);
  });

  it("rejects a server thread with another working directory", async () => {
    server({ thread: { ...directThread, cwd: "/different-workspace" } });
    await expect(sendCodexChat(desktop, { text: "Follow up" })).rejects.toThrow("identity and working directory");
    expect(writes()).toEqual([]);
  });

  it.each([{ model: "unknown" }, { model: "next", effort: "unsupported" }])("rejects unlisted overrides %o at send time", async overrides => {
    server();
    await expect(sendCodexChat(desktop, { text: "Follow up", ...overrides })).rejects.toMatchObject({ reason: "validation" });
    expect(writes()).toEqual([]);
  });

  it("blocks a thread which became busy after options were read", async () => {
    server({ afterCatalog: { ...directThread, status: { type: "active" } } });
    await expect(sendCodexChat(desktop, { text: "Follow up", model: "next" })).rejects.toThrow("busy");
    expect(writes()).toEqual([]);
  });

  it("continues a verified terminal CLI session with its current settings", async () => {
    server({ thread: terminalCli() });
    await sendCodexChat(cli, { text: "Follow up" });
    expect(writes()).toEqual([
      ["thread/resume", { threadId: id, cwd: cli.directory, modelProvider: "openai", model: "current", excludeTurns: true, config: { model_reasoning_effort: "low" } }],
      ["turn/start", { threadId: id, clientUserMessageId: expect.any(String), input: [{ type: "text", text: "Follow up", text_elements: [] }] }]
    ]);
  });

  it("does not resume a terminal CLI session whose rollout still has a writer", async () => {
    server({ thread: terminalCli() });
    vi.mocked(hasRolloutWriter).mockReturnValue(true);
    await expect(codexChatOptions(cli)).resolves.toMatchObject({ reason: expect.stringContaining("busy") });
    await expect(sendCodexChat(cli, { text: "Follow up" })).rejects.toThrow("busy");
    expect(writes()).toEqual([]);
  });

  it("withholds the prompt if the resumed CLI would have different access", async () => {
    server({ thread: terminalCli(), sandbox: { type: "readOnly", networkAccess: true } });
    await expect(sendCodexChat(cli, { text: "Follow up" })).rejects.toThrow("original permissions");
    expect(writes().map(([method]) => method)).toEqual(["thread/resume"]);
  });
});
