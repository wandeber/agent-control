import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatService } from "../src/activity/chat.js";
import { ActivityMonitor } from "../src/activity/monitor.js";
import { createDefaultAdapterRegistry } from "../src/adapters/registry.js";
import { AgentDefinitionService } from "../src/agent-definitions.js";
import { AgentController } from "../src/core/controller.js";
import { GroupService } from "../src/groups.js";
import { SqliteStore } from "../src/storage/sqlite-store.js";
import { readUsageAttribution, usageBotId } from "../src/usage/attribution.js";

const started = Date.parse("2026-09-11T12:00:00Z");
const native = "11111111-1111-4111-8111-111111111111";
const companyId = "company";
const room = { companyId, departmentId: "studio" };
const definitionId = "worker";
let controlHome: string;
let store: SqliteStore;
let controller: AgentController;
let chat: ChatService;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(started);
  controlHome = mkdtempSync(join(tmpdir(), "ac-usage-attribution-"));
  vi.stubEnv("AGENT_CONTROL_HOME", controlHome);
  store = new SqliteStore(":memory:");
  controller = new AgentController(store, createDefaultAdapterRegistry());
  const offices = new GroupService(store, new AgentDefinitionService(controller));
  chat = new ChatService(store, controller, new ActivityMonitor(store), offices);
  store.db.prepare("insert into office_companies values (?, 1, ?)").run(companyId, JSON.stringify({
    name: "Company", departments: [{ id: "studio", name: "Studio", members: [{ definitionId }] },
      { id: "research", name: "Research", members: [{ definitionId }] }]
  }));
});

afterEach(async () => {
  chat.close();
  await controller.dispose();
  store.close();
  rmSync(controlHome, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("attributes current and superseded seats by time, keeping a shared company when the department is ambiguous", () => {
  const historicalRun = store.createRun({ title: "Older office assignment" });
  const agent = store.createAgent({ runId: historicalRun.run_id, backend: "codex-thread", title: "Earlier title",
    backendHandle: { thread_id: native }, role: "office_member", objective: "Private objective" });
  store.db.prepare("insert into office_jobs values (?, ?, ?, ?, 'completed', ?, ?, '[]', null)")
    .run("old-job", companyId, "research", started, process.pid, JSON.stringify({
      runId: historicalRun.run_id, prompt: "Private prompt",
      members: [{ agentId: agent.agent_id, definitionId, name: "Historical label", finishedAt: started + 30_000 }]
    }));
  vi.setSystemTime(started + 10_000);
  const nextRun = store.createRun({ title: "Current office assignment" });
  const next = store.createAgent({ runId: nextRun.run_id, backend: "codex-thread", title: "Current title",
    backendHandle: { thread_id: native }, role: "office_member" });
  store.db.prepare("insert into office_sessions values (?, ?, ?, ?, ?)").run(companyId, "studio", definitionId, next.agent_id, "fixture");

  const attribution = readUsageAttribution(store, [{ definition_id: definitionId, name: "Saved agent label" }]);
  const studioBot = usageBotId(companyId, "studio", definitionId);
  const researchBot = usageBotId(companyId, "research", definitionId);
  const id = `codex:${native}`;
  expect(attribution.companies).toEqual([{ id: companyId, name: "Company" }]);
  expect(attribution.departments).toEqual([{ id: "studio", companyId, name: "Studio" }, { id: "research", companyId, name: "Research" }]);
  expect(attribution.bots).toEqual([
    { id: studioBot, companyId, departmentId: "studio", name: "Saved agent label" },
    { id: researchBot, companyId, departmentId: "research", name: "Saved agent label" }
  ]);
  expect(attribution.identify(id, started - 1)).toEqual({});
  expect(attribution.identify(id, started + 1)).toEqual({ companyId, departmentId: "research", botId: researchBot, title: "Earlier title" });
  expect(attribution.identify(id, started + 10_000)).toEqual({ companyId });
  expect(attribution.identify(id, started + 31_000)).toMatchObject({ ...room, botId: studioBot });
});

it("resolves room placements by native identity or the exact worker state", () => {
  const run = store.createRun({ title: "Office guests" });
  const backends = ["codex-cli", "pi-rpc"];
  const agents = backends.map(backend => store.createAgent({ runId: run.run_id, backend, title: backend, role: "chat" }));
  const [codex, pi] = agents;
  for (const agent of agents) {
    const dir = join(controlHome, "runs", run.run_id, "agents", agent.agent_id, agent.backend);
    mkdirSync(dir, { recursive: true });
    store.updateAgent(agent.agent_id, { backendHandle: { dir, access_agent_id: agent.agent_id } });
    writeFileSync(join(dir, "state.json"), JSON.stringify({
      status: "completed", updated_at: new Date(started).toISOString(),
      ...(agent === codex ? { thread_id: native } : { session_id: native, tool_host_thread_id: "wrong-native-id" })
    }));
    store.db.prepare("insert into chat_locations values (?, ?, ?)").run(`control:${agent.agent_id}`, companyId, "studio");
  }
  const guest = "openchamber:ses_direct";
  store.db.prepare("insert into chat_locations values (?, ?, ?)").run(guest, companyId, "research");
  const unrelated = store.createAgent({ runId: run.run_id, backend: "codex-cli", title: "Different worker", role: "chat",
    backendHandle: { dir: join(controlHome, "runs", run.run_id, "agents", codex.agent_id, codex.backend) } });
  store.db.prepare("insert into chat_locations values (?, ?, ?)").run(`control:${unrelated.agent_id}`, companyId, "research");

  const attribution = readUsageAttribution(store);
  expect(attribution.resolveThreadId(`control:${codex.agent_id}`)).toBe(`codex:${native}`);
  expect(attribution.resolveThreadId(`control:${pi.agent_id}`)).toBe(`pi:${native}`);
  expect(attribution.resolveThreadId(`control:${unrelated.agent_id}`)).toBe(`control:${unrelated.agent_id}`);
  expect(attribution.identify(`codex-cli:${native}`, started)).toEqual({ ...room, title: "codex-cli" });
  expect(attribution.identify(`pi:${native}`, started)).toEqual({ ...room, title: "pi-rpc" });
  expect(attribution.identify(guest, started)).toEqual({ companyId, departmentId: "research" });
  expect(attribution.identify("codex:wrong-native-id", started)).toEqual({});
});
