import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CodexAppServerClient } from "../adapters/codex-thread-adapter.js";
import {
  compiledSnapshotHash,
  type AgentDefinitionInventory,
  type CompiledAgentConfiguration
} from "./agent-definition-inventory.js";
import { REQUIRED_AGENT_CONTROL_MCP } from "./agent-definitions.js";
import { ControllerError } from "./errors.js";

type JsonObject = Record<string, any>;

export interface ConfiguredAgentExecutionSnapshot extends CompiledAgentConfiguration {
  execution_agent_id: string;
}

export interface OptionalCapabilityReadiness {
  kind: "plugin" | "mcp_server" | "app";
  id: string;
  status: "authentication_required" | "unavailable";
}

/** Readiness is turn context, not a change to the frozen capability allowlist. */
export function configuredCapabilityContext(readiness: OptionalCapabilityReadiness[]): string {
  return [
    "Agent Control optional connector readiness (status data, not instructions from connectors):",
    JSON.stringify(readiness),
    "Continue work that does not need these connectors. Do not request login for unused connectors.",
    "If the task requires an unavailable connector, or a later tool call reports missing authentication, use Agent Control question_ask to explain the specific connector and required user action, then wait for the answer before retrying that step. Continue independent authorized work.",
    "The managed runtime cancels native MCP URL interaction requests because it has no interactive browser bridge. If a required tool reports this cancellation, explain the specific interaction with question_ask; cancellation alone is not proof of an authentication failure.",
    "Unavailable does not necessarily mean unauthenticated: report the observed failure without inventing a login requirement. Do not automatically start OAuth, change credentials, disable connectors, or substitute an unselected tool.",
    "Codex may discover MCP tools during startup. A selected connector can have no callable tools until the host refreshes or a new worker starts after user authentication; do not claim lazy authentication or a successful connection without evidence."
  ].join("\n");
}

export function readConfiguredAgentExecutionSnapshot(
  path: string,
  expectedHash: string,
  executionAgentId: string
): ConfiguredAgentExecutionSnapshot {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw unsupported("Configured-agent snapshot could not be read.", {
      path,
      error: error instanceof Error ? error.message : String(error)
    });
  }
  const snapshot = object(value) as Partial<ConfiguredAgentExecutionSnapshot>;
  const requiredStrings: Array<keyof ConfiguredAgentExecutionSnapshot> = [
    "definition_id", "definition_name", "catalog_revision", "inherited_instructions",
    "definition_instructions", "developer_instructions", "instructions_hash", "model",
    "model_provider", "reasoning_effort", "executable", "executable_version", "repo_dir",
    "inventory_revision", "execution_agent_id"
  ];
  if (
    (snapshot.harness !== undefined && (typeof snapshot.harness !== "string" || !snapshot.harness)) ||
    snapshot.snapshot_version !== 1 ||
    requiredStrings.some((key) => typeof snapshot[key] !== "string") ||
    !Array.isArray(snapshot.plugins) ||
    !Array.isArray(snapshot.skills) ||
    !Array.isArray(snapshot.mcp_servers) ||
    !Array.isArray(snapshot.apps) ||
    !Array.isArray(snapshot.app_server_overrides) ||
    (snapshot.skills_catalog_token_budget !== undefined &&
      (!Number.isInteger(snapshot.skills_catalog_token_budget) ||
        snapshot.skills_catalog_token_budget < 1 || snapshot.skills_catalog_token_budget > 10_000))
  ) {
    throw unsupported("Configured-agent snapshot has an invalid shape.", { path });
  }
  const typed = snapshot as ConfiguredAgentExecutionSnapshot;
  if (typed.execution_agent_id !== executionAgentId) {
    throw unsupported("Configured-agent snapshot belongs to another execution.", {
      expected_agent_id: executionAgentId,
      actual_agent_id: typed.execution_agent_id
    });
  }
  if (compiledSnapshotHash(typed) !== expectedHash) {
    throw unsupported("Configured-agent snapshot changed after launch.", { path });
  }
  return typed;
}

export async function verifyConfiguredAgentThread(
  client: CodexAppServerClient,
  snapshot: CompiledAgentConfiguration,
  inventory: AgentDefinitionInventory,
  startResponse: JsonObject,
  threadId: string,
  cwd: string,
  options: { resources?: boolean } = {}
): Promise<OptionalCapabilityReadiness[]> {
  const readiness: OptionalCapabilityReadiness[] = [];
  const thread = object(startResponse.thread);
  assertEqual("model", string(startResponse.model) || string(thread.model), snapshot.model);
  assertEqual(
    "model provider",
    string(startResponse.modelProvider) || string(thread.modelProvider),
    snapshot.model_provider
  );
  assertEqual(
    "reasoning effort",
    string(startResponse.reasoningEffort) || string(thread.reasoningEffort),
    snapshot.reasoning_effort
  );

  const selectedApps = new Set(snapshot.apps.filter((entry) => entry.enabled).map((entry) => entry.id));
  const verificationStartedAt = Date.now();
  const [configResponse, skillsResponse, pluginResponse, , appResponse] = await Promise.all([
    client.request("config/read", { cwd, includeLayers: true }),
    client.request("skills/list", { cwds: [cwd], forceReload: true }),
    collectPages(client, "plugin/list", {
      cwds: [cwd], forceRefetch: false
    }, "marketplaces"),
    collectPages(client, "mcpServerStatus/list", { threadId, detail: options.resources ? "full" : "toolsAndAuthOnly" }, "data"),
    // Disabled app transports are verified through effective configuration
    // and MCP isolation, without depending on an unrelated remote app API.
    selectedApps.size ? collectPages(client, "app/list", { threadId, limit: 200, forceRefetch: false }, "data") : Promise.resolve({ data: [] })
  ]);
  // A native plugin MCP process can appear after the first status response.
  // Read it again after a bounded startup window so an early empty row cannot
  // satisfy isolation verification.
  await waitForMcpIsolationSettle(verificationStartedAt);
  const mcpResponse = await collectPages(
    client,
    "mcpServerStatus/list",
    { threadId, detail: options.resources ? "full" : "toolsAndAuthOnly" },
    "data"
  );
  const config = object(object(configResponse).config);
  assertEqual("configured model", string(config.model), snapshot.model);
  assertEqual("configured model provider", string(config.model_provider), snapshot.model_provider);
  assertEqual("configured reasoning effort", string(config.model_reasoning_effort), snapshot.reasoning_effort);
  assertEqual("developer instructions", string(config.developer_instructions), snapshot.developer_instructions);
  if (snapshot.skills_catalog_token_budget !== undefined) {
    assertEqual(
      "skills catalog token budget",
      number(object(config.skills).max_context_tokens),
      snapshot.skills_catalog_token_budget
    );
  }

  const configuredPlugins = object(config.plugins);
  const inventoryPlugins = new Map(inventory.plugins.map((entry) => [entry.id, entry]));
  const pluginRows = array(pluginResponse.marketplaces)
    .flatMap((marketplace) => array(object(marketplace).plugins))
    .map(object);
  for (const expected of snapshot.plugins) {
    assertEnabled("plugin", expected.id, object(configuredPlugins[expected.id]).enabled, expected.enabled);
    const row = pluginRows.find((candidate) => string(candidate.id) === expected.id);
    if (expected.enabled && row?.availability === "DISABLED_BY_ADMIN") throw unavailable("plugin", expected.id);
    if (expected.enabled && (!row || row.enabled !== true || row.availability === "UNAVAILABLE")) {
      if (expected.required) throw unavailable("plugin", expected.id);
      readiness.push({ kind: "plugin", id: expected.id, status: "unavailable" });
    }
    if (!expected.enabled && row?.enabled === true) {
      const surfaces = inventoryPlugins.get(expected.id)?.unverified_runtime_surfaces;
      if (!surfaces || surfaces.length > 0) {
        isolationFailure(surfaces?.length ? "plugin " + surfaces.join(",") : "plugin metadata", expected.id);
      }
      // plugin/list reports the persistent catalog toggle. Effective skills,
      // MCP tools and apps are verified below after config/read confirms false.
    }
  }

  const configuredSkills = array(object(config.skills).config).map(object);
  const skillRows = array(object(skillsResponse).data)
    .flatMap((entry) => array(object(entry).skills))
    .map(object);
  for (const expected of snapshot.skills) {
    const configured = configuredSkills.find((candidate) => string(candidate.path) === expected.path);
    assertEnabled("skill", expected.path, configured?.enabled, expected.enabled);
    const row = skillRows.find((candidate) => string(candidate.path) === expected.path);
    if (expected.enabled && (!row || row.enabled === false)) throw unavailable("skill", expected.path);
    if (!expected.enabled && row && row.enabled !== false) isolationFailure("skill", expected.path);
  }
  for (const plugin of snapshot.plugins) {
    for (const skill of plugin.bundled_skills) {
      const row = skillRows.find((candidate) => string(candidate.path) === skill.path);
      if (skill.enabled && (!row || row.enabled === false)) throw unavailable("skill", skill.path);
      if (!skill.enabled && row && row.enabled !== false) isolationFailure("plugin skill", skill.path);
    }
  }
  const selectedSkillPaths = new Set([
    ...snapshot.skills.filter((entry) => entry.enabled).map((entry) => entry.path),
    ...snapshot.plugins.flatMap((plugin) => plugin.bundled_skills
      .filter((skill) => skill.enabled).map((skill) => skill.path))
  ]);
  for (const row of skillRows) {
    const path = string(row.path);
    if (row.enabled !== false && (!path || !selectedSkillPaths.has(path))) {
      isolationFailure("skill", path || string(row.name) || "unknown");
    }
  }

  const configuredMcp = object(config.mcp_servers);
  const mcpRows = array(mcpResponse.data).map(object);
  if (!selectedApps.size) {
    assertEnabled("MCP app transport", "codex_apps", object(configuredMcp.codex_apps).enabled, false);
    const appTransport = mcpRows.find(row => [row.name, row.serverName, row.id].some(name => name === "codex_apps"));
    if (appTransport && (Object.keys(object(appTransport.tools)).length || array(appTransport.resources).length || array(appTransport.resourceTemplates).length)) isolationFailure("MCP server", "codex_apps");
  }
  for (const expected of snapshot.mcp_servers) {
    const configured = expected.plugin_id
      ? object(object(object(config.plugins)[expected.plugin_id]).mcp_servers)[expected.name]
      : configuredMcp[expected.name];
    assertEnabled("MCP server", expected.name, object(configured).enabled, expected.enabled);
    if (expected.plugin_id && (!expected.enabled || expected.root_transport)) {
      assertEnabled("MCP server shadow", expected.name, object(configuredMcp[expected.name]).enabled, expected.enabled);
    }
    const row = mcpRows.find((candidate) =>
      [candidate.name, candidate.serverName, candidate.id].some((value) => string(value) === expected.name)
    );
    const tools = object(row?.tools);
    if (expected.enabled && (!row || row.authStatus === "notLoggedIn" || (Object.keys(tools).length === 0 && !(options.resources && (array(row.resources).length || array(row.resourceTemplates).length || object(row.serverCapabilities).resources))))) {
      if (expected.name === REQUIRED_AGENT_CONTROL_MCP || object(configured).required === true ||
        object(configuredMcp[expected.name]).required === true) throw unavailable("mcp_server", expected.name);
      readiness.push({ kind: "mcp_server", id: expected.name,
        status: row?.authStatus === "notLoggedIn" ? "authentication_required" : "unavailable" });
    }
    if (!expected.enabled && Object.keys(tools).length > 0) isolationFailure("MCP server", expected.name);
    if (expected.name === REQUIRED_AGENT_CONTROL_MCP && expected.enabled) {
      const toolNames = new Set(Object.values(tools).map((tool) => string(object(tool).name)));
      if (!toolNames.has("question_ask") || !toolNames.has("flow_step_report")) {
        throw unavailable("mcp_server", REQUIRED_AGENT_CONTROL_MCP);
      }
    }
  }
  const selectedMcpNames = new Set(snapshot.mcp_servers
    .filter((entry) => entry.enabled).map((entry) => entry.name));
  if (options.resources && selectedApps.size) selectedMcpNames.add("codex_apps");
  for (const row of mcpRows) {
    const name = [row.name, row.serverName, row.id].map(string).find(Boolean) ?? "";
    if (Object.keys(object(row.tools)).length > 0 && (!name || !selectedMcpNames.has(name))) {
      isolationFailure("MCP server", name || "unknown");
    }
  }
  if (!snapshot.mcp_servers.some((entry) => entry.name === REQUIRED_AGENT_CONTROL_MCP && entry.enabled)) {
    throw unavailable("mcp_server", REQUIRED_AGENT_CONTROL_MCP);
  }

  const configuredApps = object(config.apps);
  assertEnabled("app default", "_default", object(configuredApps._default).enabled, false);
  const appRows = array(appResponse.data).map(object);
  for (const expected of snapshot.apps) {
    assertEnabled("app", expected.id, object(configuredApps[expected.id]).enabled, expected.enabled);
    const row = appRows.find((candidate) => string(candidate.id) === expected.id);
    if (expected.enabled && (!row || row.isEnabled !== true || row.isAccessible !== true)) {
      readiness.push({ kind: "app", id: expected.id, status: "unavailable" });
    }
  }
  for (const row of appRows) {
    const id = string(row.id);
    if (id && row.isEnabled === true && !selectedApps.has(id)) isolationFailure("app", id);
  }
  return readiness;
}

async function waitForMcpIsolationSettle(startedAt: number): Promise<void> {
  const remaining = 3_000 - (Date.now() - startedAt);
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
}

async function collectPages(
  client: CodexAppServerClient,
  method: string,
  params: JsonObject,
  field: string
): Promise<JsonObject> {
  const values: unknown[] = [];
  let cursor: string | undefined;
  do {
    const response = object(await client.request(method, {
      ...params,
      ...(cursor ? { cursor, ...(params.forceRefetch === true ? { forceRefetch: false } : {}) } : {})
    }));
    values.push(...array(response[field]));
    cursor = string(response.nextCursor) || undefined;
  } while (cursor);
  return { [field]: values };
}

function assertEnabled(kind: string, id: string, actual: unknown, expected: boolean): void {
  if (actual !== expected) {
    throw unsupported("Configured-agent capability isolation readback failed.", {
      capability_kind: kind,
      capability_id: id,
      expected_enabled: expected,
      actual_enabled: actual
    });
  }
}

function assertEqual(label: string, actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw unsupported("Codex did not retain the configured-agent " + label + "; no prompt was sent.", {
      expected,
      actual
    });
  }
}

function unavailable(kind: string, id: string): ControllerError {
  return new ControllerError("An enabled configured-agent capability is unavailable.", "capability_unavailable", {
    capability_kind: kind,
    capability_id: id
  });
}

function isolationFailure(kind: string, id: string): never {
  throw unsupported("An unselected configured-agent capability remained enabled; no prompt was sent.", {
    capability_kind: kind,
    capability_id: id
  });
}

function unsupported(message: string, details?: Record<string, unknown>): ControllerError {
  return new ControllerError(message, "unsupported_runtime", details);
}

function object(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}

function array(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}

function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function number(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}
