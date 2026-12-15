import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compileAgentConfiguration, loadAgentDefinitionInventory } from "../src/core/agent-definition-inventory.js";
import { REQUIRED_AGENT_CONTROL_PLUGIN } from "../src/core/agent-definitions.js";
import { AgentDefinitionService } from "../src/agent-definitions.js";

const fixture = vi.hoisted(() => ({ provider: "custom", artworkRoot: "", remotePlugin: false, appReadFails: false,
  pluginHooks: [] as unknown, omitSurfaceMetadata: false, remoteSkills: false, remotePluginCount: 1, delayReads: false, inFlight: 0, maxInFlight: 0,
  calls: [] as Array<{ method: string; args: string[]; params?: Record<string, unknown> }> }));
vi.mock("../src/adapters/codex-thread-adapter.js", () => ({
  CodexAppServerClient: class {
    constructor(_url: string, _token: unknown, readonly options: { args: string[] }) {}
    async initialize() {}
    close() {}
    async closeAndWait() {}
    async request(method: string, params?: { marketplaceKinds?: string[]; pluginName?: string; remoteMarketplaceName?: string }) {
      const args = this.options.args;
      fixture.calls.push({ method, args, params });
      const disabled = args.some(arg => arg.startsWith("plugins="));
      switch (method) {
        case "config/read": return { config: { model_provider: fixture.provider, model: "local-alias", plugins: { [REQUIRED_AGENT_CONTROL_PLUGIN]: { enabled: !disabled } }, model_providers: { custom: {} }, ...(fixture.appReadFails ? { apps: { "optional-app": { enabled: true } } } : {}) } };
        case "app/read": throw new Error("Optional app metadata unavailable");
        case "skills/list": return { data: [{ skills: [{ name: "Control", path: "/fixture/control/SKILL.md", enabled: !disabled }, ...(fixture.artworkRoot ? [{ name: "Illustrated", path: join(fixture.artworkRoot, "skill/SKILL.md"), interface: { iconSmall: join(fixture.artworkRoot, "skill/icon.svg") } }] : [])] }] };
        case "plugin/list": return { marketplaces: [{ name: "agent-control", plugins: [{ id: REQUIRED_AGENT_CONTROL_PLUGIN, name: "agent-control", installed: true, enabled: true, ...(fixture.artworkRoot ? { source: { path: fixture.artworkRoot }, interface: { composerIcon: null, logo: join(fixture.artworkRoot, "missing.svg"), logoDark: null } } : {}) }, ...(params?.marketplaceKinds?.includes("local") ? [{ id: "legacy@old-local", name: "legacy", installed: true, enabled: true }] : [{ id: "legacy@effective-remote", name: "legacy", installed: false, enabled: false }])] }, ...(fixture.remotePlugin ? [{ name: "curated-remote", plugins: Array.from({ length: fixture.remotePluginCount }, (_, index) => ({ id: index ? `alias-${index}@curated-remote` : "app-alias@curated-remote", name: index ? `alias-${index}` : "app-alias", remotePluginId: index ? `plugin_asdk_app_real_${index}` : "plugin_asdk_app_real", installed: true, enabled: false, localVersion: "1.0.0" })) }] : [])], nextCursor: null };
        case "plugin/read": if (params?.remoteMarketplaceName === "curated-remote") {
          if (!params.pluginName?.startsWith("plugin_asdk_app_real")) throw new Error("Remote plugin not found");
          fixture.inFlight++; fixture.maxInFlight = Math.max(fixture.maxInFlight, fixture.inFlight);
          try {
            if (fixture.delayReads) await new Promise(resolve => setTimeout(resolve, 20));
            return { plugin: { skills: fixture.remoteSkills ? [{ name: "late-skill", path: null, enabled: true }, { name: "disabled-late", path: null, enabled: false }] : [], mcpServers: [],
              ...(fixture.omitSurfaceMetadata ? {} : { hooks: fixture.pluginHooks, scheduledTasks: null }) } };
          } finally { fixture.inFlight--; }
        }
          return { plugin: { skills: [{ name: "Control", path: "/fixture/control/SKILL.md" }, { name: "Metadata only", path: "/fixture/missing/SKILL.md" }], mcpServers: ["agent_control"],
            ...(fixture.omitSurfaceMetadata ? {} : { hooks: fixture.pluginHooks, scheduledTasks: null }) } };
        case "model/list": return { data: [{ model: args.includes('model_provider="openai"') || fixture.provider === "openai" ? "public-model" : "custom-model", supportedReasoningEfforts: [{ reasoningEffort: "high" }] }], nextCursor: null };
        default: throw new Error("Unexpected discovery request: " + method);
      }
    }
  }
}));
const roots: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); fixture.calls = []; fixture.artworkRoot = ""; fixture.remotePlugin = false; fixture.appReadFails = false; fixture.pluginHooks = []; fixture.omitSurfaceMetadata = false; fixture.remoteSkills = false; fixture.remotePluginCount = 1; fixture.delayReads = false; fixture.inFlight = 0; fixture.maxInFlight = 0; });

describe("configured-agent provider inventory", () => {
  // The Codex fixtures must not launch Pi or discover models from the developer's account.
  beforeEach(() => { vi.stubEnv("AGENT_CONTROL_PI_BIN", join(import.meta.dirname, "missing-pi")); });

  it("saves a named MCP definition with compatible inventory defaults", async () => {
    const root = mkdtempSync(join(tmpdir(), "agent-inventory-new-definition-")); roots.push(root);
    vi.stubEnv("CODEX_HOME", root);
    vi.stubEnv("CODEX_THREAD_ID", "");
    vi.stubEnv("AGENT_CONTROL_TOKEN", "");
    vi.stubEnv("AGENT_CONTROL_HOME", root);
    vi.stubEnv("AGENT_CONTROL_CODEX_CLI_BIN", process.execPath);
    fixture.provider = "openai";
    const catalog = new AgentDefinitionService({} as never);
    const { definition } = await catalog.configureFromTool({
      operation: "create", repo_dir: root, patch: { name: "Fixture Audio Agent", harness: "codex" }
    });
    expect(definition).toMatchObject({ name: "Fixture Audio Agent", harness: "codex", model_provider: "openai",
      instructions: "", description: "", capabilities_mode: "custom" });
    expect(definition.model).toBeTruthy();
    expect(catalog.get({ name: "Fixture Audio Agent" }).definition).toEqual(definition);
    expect(fixture.calls.some(call => call.method === "thread/start" || call.method === "turn/start")).toBe(false);
  });

  it.each([
    ["unknown hook shape", "./hooks.json", false, ["hooks"]],
    ["incomplete metadata", [], true, ["plugin_metadata"]]
  ])("keeps %s fail-closed", async (_label, hooks, omit, expected) => {
    const root = mkdtempSync(join(tmpdir(), "agent-inventory-surface-")); roots.push(root);
    vi.stubEnv("CODEX_HOME", root); fixture.pluginHooks = hooks; fixture.omitSurfaceMetadata = omit;
    const inventory = await loadAgentDefinitionInventory(root, true, process.execPath);
    expect(inventory.plugins[0]?.unverified_runtime_surfaces).toEqual(expected);
  });

  it("retains configured optional apps when their display metadata request fails", async () => {
    const root = mkdtempSync(join(tmpdir(), "agent-inventory-app-")); roots.push(root);
    vi.stubEnv("CODEX_HOME", root); fixture.appReadFails = true;
    const inventory = await loadAgentDefinitionInventory(root, true, process.execPath);
    expect(inventory.apps).toContainEqual(expect.objectContaining({ id: "optional-app", name: "optional-app", available: false, enabled_by_default: true }));
    expect(fixture.calls.filter(call => call.method === "app/read")).toHaveLength(1);
    expect(fixture.calls.some(call => call.method === "mcpServer/oauth/login")).toBe(false);
  });

  it("resolves remote plugin details using the catalog identifier, including disabled installs", async () => {
    const root = mkdtempSync(join(tmpdir(), "agent-inventory-remote-")); roots.push(root);
    vi.stubEnv("CODEX_HOME", root); fixture.remotePlugin = true;
    const inventory = await loadAgentDefinitionInventory(root, true, process.execPath);
    expect(fixture.calls).toContainEqual(expect.objectContaining({ method: "plugin/read", params: {
      pluginName: "plugin_asdk_app_real", remoteMarketplaceName: "curated-remote"
    } }));
    expect(inventory.plugins).toContainEqual(expect.objectContaining({ id: "app-alias@curated-remote", enabled_by_default: false }));
  });

  it("retains installed remote skills whose metadata paths appear only after thread startup", async () => {
    const root = mkdtempSync(join(tmpdir(), "agent-inventory-native-skills-")); roots.push(root);
    vi.stubEnv("CODEX_HOME", root); fixture.remotePlugin = true; fixture.remoteSkills = true;
    const packageRoot = join(root, "plugins/cache/curated-remote/app-alias/1.0.0");
    mkdirSync(join(packageRoot, ".codex-plugin"), { recursive: true });
    writeFileSync(join(packageRoot, ".codex-plugin/plugin.json"), JSON.stringify({ name: "app-alias", version: "1.0.0", skills: "./skills" }));
    for (const name of ["late-skill", "disabled-late"]) { mkdirSync(join(packageRoot, "skills", name), { recursive: true }); writeFileSync(join(packageRoot, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: Native fixture\n---\nInstructions.\n`); }
    const inventory = await loadAgentDefinitionInventory(root, true, process.execPath);
    const plugin = inventory.plugins.find(plugin => plugin.id === "app-alias@curated-remote")!;
    expect(plugin.bundled_skills).toContainEqual(expect.objectContaining({ path: join(packageRoot, "skills/late-skill/SKILL.md"), runtime_available: false, installed_available: true, enabled_by_default: true }));
    expect(plugin.bundled_skills).toContainEqual(expect.objectContaining({ path: join(packageRoot, "skills/disabled-late/SKILL.md"), installed_available: true, enabled_by_default: false }));
    const timestamp = "2026-11-07T00:00:00.000Z";
    const compiled = compileAgentConfiguration({ definition_id: "11111111-1111-4111-8111-111111111111", name: "Closed", description: "", instructions: "", harness: "codex", model: "public-model", model_provider: "openai", reasoning_effort: "high", capabilities_mode: "custom", plugins: [], skills: [], mcp_servers: [], created_at: timestamp, updated_at: timestamp }, "fixture", inventory, root);
    const remote = compiled.plugins.find(plugin => plugin.id === "app-alias@curated-remote")!;
    expect(remote.enabled).toBe(false); expect(remote.bundled_skills).toHaveLength(2); expect(remote.bundled_skills.every(skill => !skill.enabled)).toBe(true);
    const overrides = compiled.app_server_overrides.find(value => value.startsWith("skills.config="))!;
    expect(overrides).toContain(join(packageRoot, "skills/late-skill/SKILL.md")); expect(overrides).toContain('"enabled"=false');
    const inherited = compileAgentConfiguration({ ...{ definition_id: "11111111-1111-4111-8111-111111111111", name: "Inherited", description: "", instructions: "", harness: "codex", model: "public-model", model_provider: "openai", reasoning_effort: "high", plugins: [], skills: [], mcp_servers: [], created_at: timestamp, updated_at: timestamp }, capabilities_mode: "inherit" }, "fixture", { ...inventory, plugins: inventory.plugins.map(plugin => plugin.id === remote.id ? { ...plugin, enabled_by_default: true } : plugin) }, root);
    expect(inherited.plugins.find(plugin => plugin.id === remote.id)?.bundled_skills.map(skill => [skill.name, skill.enabled])).toEqual([["disabled-late", false], ["late-skill", true]]);
  });

  it("bounds independent remote plugin reads and refreshes skills after metadata discovery", async () => {
    const root = mkdtempSync(join(tmpdir(), "agent-inventory-parallel-")); roots.push(root);
    vi.stubEnv("CODEX_HOME", root); fixture.remotePlugin = true; fixture.remotePluginCount = 8; fixture.delayReads = true;
    await loadAgentDefinitionInventory(root, true, process.execPath);
    expect(fixture.maxInFlight).toBeGreaterThan(1); expect(fixture.maxInFlight).toBeLessThanOrEqual(4);
    const lastRead = fixture.calls.findLastIndex(call => call.method === "plugin/read");
    expect(fixture.calls.findIndex((call, index) => index > lastRead && call.method === "skills/list")).toBeGreaterThan(lastRead);
  });

  it("supplies declared plugin and skill artwork to the console without adding image bytes to agent context", async () => {
    const root = mkdtempSync(join(tmpdir(), "agent-inventory-icons-")); roots.push(root);
    vi.stubEnv("CODEX_HOME", root); vi.stubEnv("AGENT_CONTROL_HOME", root);
    fixture.artworkRoot = root;
    for (const directory of [".codex-plugin", "skill"]) mkdirSync(join(root, directory));
    writeFileSync(join(root, ".codex-plugin/plugin.json"), JSON.stringify({ name: "agent-control", interface: { composerIcon: "./icon.svg", logoDark: "./dark.svg" } }));
    writeFileSync(join(root, "skill/SKILL.md"), "# Illustrated");
    for (const path of ["icon.svg", "dark.svg", "skill/icon.svg"]) writeFileSync(join(root, path), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    // Use the same qualified fixture executable as the provider discovery tests.
    vi.stubEnv("AGENT_CONTROL_CODEX_CLI_BIN", process.execPath);
    const inventory = await loadAgentDefinitionInventory(root, true, process.execPath);
    expect(inventory.plugins[0]).toMatchObject({ icon_url: expect.stringMatching(/^data:image\/svg\+xml;base64,/), icon_dark_url: expect.stringMatching(/^data:image\/svg\+xml;base64,/) });
    expect(inventory.skills[0]?.icon_url).toMatch(/^data:image\/svg\+xml;base64,/);
    const service = new AgentDefinitionService({} as never);
    expect(JSON.stringify(await service.inventory({ repo_dir: root }))).not.toContain("data:image/");
    expect(JSON.stringify(await service.inventory({ repo_dir: root }, true))).toContain("data:image/");
  });

  it.each(["custom", "openai"])("discovers public defaults with general provider %s without changing capabilities", async provider => {
    const root = mkdtempSync(join(tmpdir(), "agent-inventory-")); roots.push(root);
    vi.stubEnv("CODEX_HOME", root); fixture.provider = provider;
    const inventory = await loadAgentDefinitionInventory(root, true, process.execPath);
    expect(inventory.models).toContainEqual(expect.objectContaining({ id: "public-model", model_provider: "openai", available: true, catalog_available: true }));
    expect(inventory.providers).toContainEqual(expect.objectContaining({ id: "openai", available: true }));
    if (provider === "custom") {
      expect(inventory.models).toContainEqual(expect.objectContaining({ id: "custom-model", model_provider: "custom" }));
      expect(inventory.models).not.toContainEqual(expect.objectContaining({ id: "public-model", model_provider: "custom" }));
    }
    const publicProbe = fixture.calls.filter(call => call.args.includes('model_provider="openai"'));
    expect(publicProbe.map(call => call.method)).toEqual(provider === "custom" ? ["model/list"] : []);
    expect(inventory.plugins[0]!.enabled_by_default).toBe(true);
    expect(inventory.plugins.map(plugin => plugin.id)).toEqual([REQUIRED_AGENT_CONTROL_PLUGIN]);
    expect(inventory.plugins[0]!.bundled_skills).toContainEqual(expect.objectContaining({
      path: "/fixture/missing/SKILL.md", runtime_available: false, enabled_by_default: false
    }));
    expect(inventory.plugins[0]!.bundled_skills).toContainEqual(expect.objectContaining({
      path: "/fixture/control/SKILL.md", runtime_available: true, enabled_by_default: true
    }));
    expect(fixture.calls.filter(call => call.method === "config/write")).toEqual([]);
  });
});
