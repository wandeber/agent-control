"use client";

import { ChevronRight, Wrench } from "lucide-react";
import { useMemo, useState } from "react";
import type { TranscriptBlock } from "@/lib/chat-transcript";
import { permissionsForTool, readToolActivity } from "@/lib/tool-activity";
import type { ArtifactRecord, PermissionRequest } from "@/lib/types";
import { ChatMarkdown } from "./chat-markdown";
import { OfficeReply } from "./office-reply";
import { PermissionRequests } from "./permission-request";
import { toolTitle, ToolActivityRow } from "./tool-activity";

const emptyArtifacts: ArtifactRecord[] = [];
const emptyPermissions: PermissionRequest[] = [];

export function Transcript({ blocks, artifacts = emptyArtifacts, permissions = emptyPermissions }: {
  blocks: TranscriptBlock[];
  artifacts?: ArtifactRecord[];
  permissions?: PermissionRequest[];
}) {
  const artifactByPath = useMemo(() => new Map(artifacts.map(artifact => [artifact.path, artifact])), [artifacts]);
  const linked = new Set<string>();
  let officeContext: string | null = null;
  const entries = blocks.map(block => {
    if (block.kind === "message") {
      const label = { user: "You", assistant: "Assistant", system: "System" }[block.role];
      return <article className="chat-message" data-role={block.role} aria-label={label} key={block.id}>
        <div className="chat-message-content">
          {block.parts.map(part => {
            const goal = block.role === "user" ? officeGoal(part.text) : null;
            if (block.role === "user") officeContext = goal ? part.text : null;
            if (officeContext && block.role === "assistant" && /^@(dm\[|call\[|company\s|team\s|delegate)/m.test(part.text)) {
              return <OfficeReply key={part.id} context={officeContext} text={part.text} artifacts={artifactByPath} />;
            }
            return goal ? <div key={part.id}>
              <ChatMarkdown artifacts={artifactByPath} text={goal} />
              <details className="chat-activity-row">
                <summary><ChevronRight size={14} />Assignment context</summary>
                <div className="chat-activity-body"><pre>{part.text}</pre></div>
              </details>
            </div> : <ChatMarkdown artifacts={artifactByPath} key={part.id} text={part.text} />;
          })}
        </div>
      </article>;
    }
    if (block.kind !== "tools") {
      const label = block.kind === "reasoning" ? "Reasoning summary" : "Runtime log";
      return <details className="chat-activity-row" key={block.id}>
        <summary><ChevronRight size={14} aria-hidden="true" />{label}</summary>
        <div className="chat-activity-body">
          {block.parts.map(part => <pre key={part.id}>{part.text}</pre>)}
        </div>
      </details>;
    }
    const tools = block.parts.map(part => {
      const requests = permissionsForTool(part.metadata, permissions);
      requests.forEach(request => linked.add(request.request_id));
      return { id: part.id, text: part.text, tool: readToolActivity(part.metadata), requests };
    });
    return <ToolBatch key={block.id} tools={tools} />;
  });
  const unlinked = permissions.filter(request => !linked.has(request.request_id) && isActivePermission(request));
  return <div className="chat-transcript">
    {entries}
    <PermissionRequests requests={unlinked} />
  </div>;
}

// Keep the operator's complete goal visible. Only our own dispatch envelope
// has a separate roster, channel protocol and handoff payload.
function officeGoal(text: string) {
  const marker = text.search(/\n\nOffice assignment [a-f\d-]{36}\n\nCompany and project: /i);
  if (marker < 0 || !text.includes("\n\nOffice channels\n")) return null;
  const goal = text.slice(0, marker);
  const canonical = "\n# Canonical Prompt Content\n\n";
  return goal.startsWith("# Delegated Worker Dispatch\n\nPhase: office\n") && goal.includes(canonical)
    ? goal.slice(goal.indexOf(canonical) + canonical.length) : goal;
}

function isActivePermission(request: PermissionRequest) {
  return ["pending", "submitting", "sent"].includes(request.state);
}

interface ToolEntry {
  id: string;
  text: string;
  tool: ReturnType<typeof readToolActivity>;
  requests: PermissionRequest[];
}

function ToolBatch({ tools }: { tools: ToolEntry[] }) {
  const [expanded, setExpanded] = useState(false);
  const permissions = tools.flatMap(entry => entry.requests.filter(isActivePermission));
  if (tools.length === 1) {
    return <div className="chat-tools">
      <ToolEntryRow entry={tools[0]} />
      <PermissionRequests requests={permissions} />
    </div>;
  }
  const preview = [...new Set(tools.flatMap(({tool}) => tool ? [tool.command ? "Command" : toolTitle(tool.name)] : []))].slice(0, 3).join(" · ");
  const errors = tools.filter(({ tool }) => tool?.status === "failed" || tool?.status === "declined").length;
  const running = tools.filter(({ tool }) => tool?.status === "running").length;
  return <div className="chat-tools">
    <details className="chat-activity-row" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>
        <ChevronRight size={14} aria-hidden="true" />
        <Wrench size={14} aria-hidden="true" />
        <span className="chat-tool-count">{tools.length} tool calls</span>
        {preview && <span className="chat-tool-preview">{preview}</span>}
        <span className="chat-tool-status">
          {errors > 0 && <span data-tone="alert">{errors} {errors === 1 ? "issue" : "issues"}</span>}
          {running > 0 && <span data-tone="live">{running} running</span>}
        </span>
      </summary>
      {expanded && <div className="chat-activity-body">
        {tools.map(entry => <ToolEntryRow key={entry.id} entry={entry} />)}
      </div>}
    </details>
    <PermissionRequests requests={permissions} />
  </div>;
}

function ToolEntryRow({ entry }: { entry: ToolEntry }) {
  const history = entry.requests.filter(request => !isActivePermission(request));
  if (entry.tool) return <ToolActivityRow tool={entry.tool} history={history} />;
  return <details className="chat-activity-row">
    <summary><ChevronRight size={14} aria-hidden="true" /><Wrench size={14} aria-hidden="true" />Tool call</summary>
    <div className="chat-activity-body"><pre>{entry.text}</pre></div>
  </details>;
}
