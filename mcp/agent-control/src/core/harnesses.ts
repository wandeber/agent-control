import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { ControllerError } from "./errors.js";

export interface HarnessRuntime { executable: string; version: string; compatible: boolean; compatibility_reason?: string; }
export interface HarnessDescriptor {
  id: string;
  name: string;
  backend: string;
  backends: string[];
  executableEnvironment: string;
  command: string;
  processSandbox: boolean;
  interactivePermissions: boolean;
  portableResources: boolean;
  workPackages: boolean;
  conversationState?: { directory: string; key: string };
}
export const DEFAULT_HARNESS = "pi";
const registry = new Map<string, HarnessDescriptor>([
  ["pi", { id: "pi", name: "Pi", backend: "pi-rpc", backends: ["pi-rpc"], executableEnvironment: "AGENT_CONTROL_PI_BIN", command: "pi", processSandbox: process.platform === "darwin", interactivePermissions: false, portableResources: true, workPackages: false, conversationState: { directory: "pi-rpc", key: "tool_host_thread_id" } }],
  ["codex", { id: "codex", name: "Codex", backend: "codex-cli", backends: ["codex-cli", "codex-thread"], executableEnvironment: "AGENT_CONTROL_CODEX_CLI_BIN", command: "codex", processSandbox: true, interactivePermissions: true, portableResources: false, workPackages: true, conversationState: { directory: "codex-cli", key: "thread_id" } }]
]);
export const listHarnesses = () => [...registry.values()];
export function getHarness(id: string): HarnessDescriptor {
  const descriptor = registry.get(id);
  if (!descriptor) throw new ControllerError("The selected agent harness is not supported.", "capability_unavailable", { capability_kind: "harness", capability_id: id });
  return descriptor;
}
export function definitionHarness(value: { harness?: string }): string { return value.harness ?? DEFAULT_HARNESS; }
/** Missing execution metadata belongs to the historical Codex format. */
export function executionHarness(value: { harness?: string }): string { return value.harness ?? "codex"; }
export function harnessForBackend(backend: string): HarnessDescriptor | undefined { return listHarnesses().find(harness => harness.backends.includes(backend)); }
export function defaultWorkerBackend(profile?: string): string { return profile ? getHarness("codex").backend : getHarness(DEFAULT_HARNESS).backend; }

export function discoverHarnessRuntime(id: string): HarnessRuntime {
  const harness = getHarness(id);
  const configured = process.env[harness.executableEnvironment];
  const bundled = id === "codex" && !configured && existsSync("/Applications/ChatGPT.app/Contents/Resources/codex")
    ? "/Applications/ChatGPT.app/Contents/Resources/codex" : undefined;
  const command = configured ?? bundled ?? harness.command;
  const path = isAbsolute(command) || command.includes("/") ? command
    : spawnSync("/usr/bin/which", [command], { encoding: "utf8" }).stdout?.trim();
  try {
    if (!path) throw new Error("missing");
    accessSync(path, constants.X_OK);
    const executable = realpathSync(path);
    const result = spawnSync(executable, ["--version"], { encoding: "utf8", timeout: 10_000, env: { ...process.env, PI_OFFLINE: "1", PI_TELEMETRY: "0" } });
    if (result.status !== 0) throw new Error("version");
    return { executable, version: result.stdout.trim() || result.stderr.trim(), compatible: true };
  } catch {
    return { executable: path || command, version: "", compatible: false, compatibility_reason: `${harness.name} is not installed or its executable is unavailable.` };
  }
}

export interface HarnessCompatibility { supported: boolean; reason?: string; }
export function capabilityCompatibility(harnessId: string, kind: string, capability: { unverified_runtime_surfaces?: string[]; name?: string }): HarnessCompatibility {
  const harness = getHarness(harnessId);
  if (!harness.portableResources) return { supported: true };
  if (kind === "plugin" && capability.unverified_runtime_surfaces?.length) {
    return { supported: false, reason: `This plugin requires runtime surfaces that ${harness.name} cannot reproduce: ${capability.unverified_runtime_surfaces.join(", ")}.` };
  }
  if (kind === "mcp_server" && ["codex_app", "cua_repl", "node_repl"].includes(capability.name ?? "")) {
    return { supported: false, reason: "This server requires the owning Codex desktop or runtime interaction context." };
  }
  return { supported: true };
}
