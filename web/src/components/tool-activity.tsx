"use client";

import { Check, ChevronRight, Circle, LoaderCircle, Terminal, Wrench, X } from "lucide-react";
import { useState } from "react";
import type { ToolActivity } from "@/lib/tool-activity";
import type { PermissionRequest } from "@/lib/types";
import { PermissionRequests } from "./permission-request";

const labels = { running: "Running", completed: "Completed", failed: "Failed", declined: "Declined", unknown: "Status unavailable" };
const render = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value, null, 2);
const toolLabels: Record<string, string> = {
  commandExecution: "Run command", command_execution: "Run command", exec_command: "Run command", bash: "Run command", shell: "Run command",
  fileChange: "Change files", file_change: "Change files", apply_patch: "Apply patch",
  webSearch: "Search web", web_search: "Search web", update_plan: "Update plan", todo_list: "Update plan"
};

export function toolTitle(name: string) {
  if (Object.hasOwn(toolLabels, name)) return toolLabels[name];
  return name.trim().replaceAll(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ").replace(/^./, letter => letter.toUpperCase()) || "Tool call";
}

export function ToolActivityRow({ tool, history }: { tool: ToolActivity; history: PermissionRequest[] }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = tool.status === "running" ? LoaderCircle : tool.status === "completed" ? Check : ["failed", "declined"].includes(tool.status) ? X : Circle;
  const title = toolTitle(tool.name);
  const ToolIcon = tool.command ? Terminal : Wrench;
  return <details className="tool-activity" data-tool-state={tool.status} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>
      <ChevronRight className="tool-chevron size-3.5 shrink-0" aria-hidden="true" />
      <ToolIcon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="tool-name">{title}</span>
      <span className="tool-state"><Icon className={`size-3.5 ${tool.status === "running" ? "animate-spin" : ""}`} aria-hidden="true" />{labels[tool.status]}</span>
    </summary>
    {expanded && <div className="tool-details">
      {title !== tool.name && <ToolDetail label="Tool" value={tool.name} />}
      {tool.command && <ToolDetail label="Command" value={tool.command} />}
      {tool.input !== undefined && <ToolDetail label="Input" value={tool.input} />}
      {tool.output !== undefined && <ToolDetail label="Result" value={tool.output === "" ? "No output." : tool.output} />}
      {tool.error !== undefined && <ToolDetail label="Error" value={tool.error} />}
      {tool.exit_code !== undefined && <p className="text-xs">Exit code: {tool.exit_code}</p>}
      {tool.output === undefined && tool.error === undefined && <p>{tool.status === "running" ? "Waiting for the tool result." : "No result was recorded."}</p>}
      <PermissionRequests requests={history} />
    </div>}
  </details>;
}

function ToolDetail({ label, value }: { label: string; value: unknown }) {
  return <section><h4>{label}</h4><pre>{render(value)}</pre></section>;
}
