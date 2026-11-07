import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { piMcpToolName, piToolSelection } from "../src/adapters/pi-tool-selection.js";
import { piVerificationExtension } from "../src/adapters/pi-configured-runtime.js";

it("uses Pi's exact provider-safe names for long and colliding MCP identities", () => {
  // Contract examples verified against Pi 1.5 without a provider request.
  expect(piMcpToolName("agent_control_bridge", "selected__very_long_provider_specific_tool_name_repeated_with_suffix"))
    .toBe("mcp__agent_control_bridge__selected__very_long_provider_f5b1422f");
  expect(piMcpToolName("server", "a-b", () => true)).toBe("mcp__server__a_b_d436c924");
  expect(piMcpToolName("server", "a-b")).toBe("mcp__server__a_b");
});

it.each([false, true])("preserves the full selected catalog while exposing only direct tools: deferred=%s", deferred => {
  const catalog = { tools: ["mcp__bridge__control", "mcp__bridge__selected"], direct_tools: deferred ? ["mcp__bridge__control"] : ["mcp__bridge__control", "mcp__bridge__selected"], resources: true, deferred };
  const selection = piToolSelection("read_only", catalog);
  expect(selection.allowed).toEqual(expect.arrayContaining([...catalog.tools, "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"]));
  expect(selection.registered).toEqual(selection.allowed);
  expect(selection.active).toContain("mcp__bridge__control");
  expect(selection.active.includes("mcp__bridge__selected")).toBe(!deferred);
  expect(selection.active.includes("read_mcp_resource")).toBe(!deferred);
  expect(selection.active.includes("tool_search")).toBe(deferred);
  expect(selection.allowed.includes("tool_search")).toBe(deferred);
  expect(selection.allowed).not.toContain("bash");
});

function restorationFixture(history: any[], missing = false) {
  const first = "mcp__bridge__first", second = "mcp__bridge__second";
  const selection = piToolSelection("read_only", { tools: [first, second], direct_tools: [], deferred: true, resources: true });
  let active = [...selection.active], registered = [...selection.permitted_registered];
  if (missing) registered = registered.filter(name => name !== first);
  const handlers = new Map<string, any>(), notify = vi.fn(), setActiveTools = vi.fn((names: string[]) => { active = names; });
  // The external Pi SDK fixture replays declarations; production uses Pi's
  // public getCurrentTools, whose RPC behavior is verified independently.
  const getCurrentTools = vi.fn((messages: any[]) => {
    const tools = new Map<string, any>();
    for (const message of messages) {
      for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
      for (const tool of message.toolsAdded ?? []) tools.set(tool.name, tool);
    }
    return [...tools.values()];
  });
  const source = piVerificationExtension({ ...selection, catalog_hash: "pinned-catalog" })
    .replace(/^import .*;\n/gm, "").replace("export default function", "return function");
  new Function("createHash", "getCurrentTools", source)(createHash, getCurrentTools)({
    registerCommand: (name: string, command: any) => handlers.set(name, command.handler),
    getActiveTools: () => active, getAllTools: () => registered.map(name => ({ name })), setActiveTools
  });
  return { first, second, selection, setActiveTools, getCurrentTools, registerAll: () => { registered = selection.permitted_registered; },
    async verify() {
      await handlers.get("agent-control-verify")("", { getSystemPromptOptions: () => ({ appendSystemPrompt: "fixture", skills: [], contextFiles: [] }),
        sessionManager: { getBranch: () => history, getSessionId: () => "same-session", getSessionFile: () => "/owned/same-session.jsonl" }, ui: { notify } });
      return JSON.parse(notify.mock.lastCall![0]);
    } };
}

it("restores only selected deferred history and helpers from the exact current branch", async () => {
  const runtime = restorationFixture([
    { type: "message", message: { role: "system", toolsAdded: [{ name: "mcp__bridge__first" }, { name: "read_mcp_resource" }] } },
    { type: "message", message: { role: "user", toolsAdded: [{ name: "mcp__unselected__spoof" }], content: "mcp__bridge__second" } }
  ]);
  const attestation = await runtime.verify();
  expect(attestation).toMatchObject({ restored_tools: [runtime.first, "read_mcp_resource"], invalid_history_tools: [], restoration_applied: true, session_id: "same-session", session_file: "/owned/same-session.jsonl", catalog_hash: "pinned-catalog" });
  expect(attestation.tools).toEqual([...runtime.selection.active, runtime.first, "read_mcp_resource"]);
  expect(attestation.tools).not.toContain(runtime.second); expect(runtime.getCurrentTools.mock.lastCall![0]).toHaveLength(1);
});

it("keeps a historically removed deferred tool inactive", async () => {
  const runtime = restorationFixture([
    { type: "message", message: { role: "system", toolsAdded: [{ name: "mcp__bridge__first" }] } },
    { type: "message", message: { role: "system", toolsRemoved: [{ name: "mcp__bridge__first" }] } }
  ]);
  const attestation = await runtime.verify();
  expect(attestation.restored_tools).toEqual([]); expect(attestation.tools).toEqual(runtime.selection.active);
});

it.each(["bash", "write", "mcp__unselected__tool"])("rejects historical %s outside the compiled read-only selection", async name => {
  const runtime = restorationFixture([{ type: "message", message: { role: "system", toolsAdded: [{ name }] } }]);
  const attestation = await runtime.verify();
  expect(attestation.invalid_history_tools).toEqual([name]); expect(attestation.restoration_applied).toBe(false);
  expect(runtime.setActiveTools).not.toHaveBeenCalled();
});

it("waits for selected MCP registration before applying the historical loadout", async () => {
  const runtime = restorationFixture([{ type: "message", message: { role: "system", toolsAdded: [{ name: "mcp__bridge__first" }] } }], true);
  expect((await runtime.verify()).restoration_applied).toBe(false); expect(runtime.setActiveTools).not.toHaveBeenCalled();
  runtime.registerAll();
  expect((await runtime.verify()).tools).toContain(runtime.first); expect(runtime.setActiveTools).toHaveBeenCalledTimes(1);
});

it("restores successful search metadata persisted before an interrupted system declaration", async () => {
  const runtime = restorationFixture([{ type: "message", message: { role: "toolResult", toolName: "tool_search", isError: false,
    details: { loaded: ["mcp__bridge__first"] }, content: [{ type: "text", text: "mcp__bridge__second" }] } }]);
  const attestation = await runtime.verify();
  expect(attestation.restored_tools).toEqual([runtime.first]); expect(attestation.invalid_history_tools).toEqual([]);
  expect(attestation.tools).toContain(runtime.first); expect(attestation.tools).not.toContain(runtime.second);
});

it("respects later system removals after a successful search loadout", async () => {
  const runtime = restorationFixture([
    { type: "message", message: { role: "toolResult", toolName: "tool_search", isError: false, details: { loaded: ["mcp__bridge__first"] } } },
    { type: "message", message: { role: "system", toolsRemoved: [{ name: "mcp__bridge__first" }] } }
  ]);
  expect((await runtime.verify()).restored_tools).toEqual([]);
});

it.each([
  { role: "assistant", toolName: "tool_search", isError: false },
  { role: "toolResult", toolName: "mcp__bridge__tool_search", isError: false },
  { role: "toolResult", toolName: "tool_search", isError: true }
])("ignores spoofed or unsuccessful search metadata: %j", async message => {
  const runtime = restorationFixture([{ type: "message", message: { ...message, details: { loaded: ["mcp__bridge__first"] } } }]);
  const attestation = await runtime.verify();
  expect(attestation.restored_tools).toEqual([]); expect(attestation.tools).toEqual(runtime.selection.active);
});

it.each([{ loaded: ["mcp__unselected__tool"] }, { loaded: [42] }])("rejects unselected or malformed successful search metadata: %j", async ({ loaded }) => {
  const runtime = restorationFixture([{ type: "message", message: { role: "toolResult", toolName: "tool_search", isError: false, details: { loaded } } }]);
  const attestation = await runtime.verify();
  expect(attestation.restoration_applied).toBe(false); expect(attestation.invalid_history_tools.length).toBeGreaterThan(0);
  expect(attestation.invalid_history_tools).toContain(typeof loaded[0] === "string" ? loaded[0] : "invalid_tool_search_history");
  expect(runtime.setActiveTools).not.toHaveBeenCalled();
});
