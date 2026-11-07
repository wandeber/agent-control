import { createHash } from "node:crypto";
import type { PiSandbox } from "./pi-sandbox.js";

export const PI_BRIDGE_SERVER = "agent_control_bridge";
const nativeTools = ["read", "bash", "edit", "write", "grep", "find", "ls"];
const readOnlyTools = ["read", "grep", "find", "ls"];
const resourceTools = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"];

/** Match Pi 1.5's model-facing MCP name, including its 64-character limit. */
export function piMcpToolName(server: string, tool: string, isTaken: (name: string) => boolean = () => false): string {
  const name = `mcp__${server}__${tool}`.replace(/[^A-Za-z0-9_]/g, "_");
  if (name.length <= 64 && !isTaken(name)) return name;
  const hash = createHash("sha256").update(`${server}\0${tool}`).digest("hex").slice(0, 8);
  return `${name.slice(0, 55)}_${hash}`;
}

export function piToolSelection(sandbox: PiSandbox, catalog?: { tools: string[]; direct_tools: string[]; deferred: boolean; resources: boolean }) {
  const native = sandbox === "read_only" ? readOnlyTools : nativeTools;
  const resources = catalog?.resources ? resourceTools : [];
  const discovery = catalog?.deferred ? ["tool_search"] : [];
  // Pi's --tools filters extension activation too. Include every selected MCP
  // name so deferred tools remain callable, without making them model-facing.
  const allowed = [...new Set([...native, ...(catalog?.tools ?? []), ...resources, ...discovery])];
  const active = [...new Set([...native, ...(catalog?.direct_tools ?? []), ...(!catalog?.deferred ? resources : []), ...discovery])];
  return { allowed, registered: allowed, active, restorable: allowed.filter(name => !active.includes(name)),
    // Native tools may stay registered while inactive. These controlled
    // builtin helpers may also register before MCP finishes connecting.
    permitted_registered: [...new Set([...nativeTools, ...(catalog?.tools ?? []), ...(catalog ? [...resourceTools, "tool_search"] : [])])] };
}
