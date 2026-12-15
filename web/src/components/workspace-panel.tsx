"use client";

import { QuestionCards } from "./user-questions";
import { readToolActivity } from "@/lib/tool-activity";
import { buildTranscript, runtimeLogBlock, type TranscriptBlock } from "@/lib/chat-transcript";
import { AgentAccess } from "./agent-access";
import { Transcript } from "./chat-transcript";
import { ReplyBox } from "./conversation";

import { agentTokenLabel, agentModelLabel } from "@/lib/agent-presentation";
import { AgentCostLabel } from "./agent-cost-label";

import { useQuery } from "@tanstack/react-query";
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import {
  ArrowDown,
  Clock3,
  FileImage,
  FileText,
  Files,
  Image as ImageIcon,
  ListTree,
  MessageSquareText,
  ScrollText
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { artifactImageUrl, fetchAgentLog, fetchAgentMessages, useNativeQuestions } from "@/lib/api";
import { compactId, formatDateTime, safeJson } from "@/lib/format";
import { agentFlowSteps, artifactReferencesFlowStep, eventReferencesFlowStep, flowStepOrdinal } from "@/lib/flow-steps";
import { buildFlowEvidenceView } from "@/lib/flow-evidence";
import { shouldTryMcpApp } from "@/lib/mcp-app";
import type { AgentLogTail, AgentMessage, ArtifactRecord, DashboardSnapshot, EventRecord, FlowStepInstanceRecord, PermissionRequest } from "@/lib/types";
import {
  MAX_AGENT_MESSAGE_LIMIT,
  agentLogQueryKey,
  agentMessagesQueryKey,
  workspaceRefreshPolicy
} from "@/lib/workspace-refresh-policy";
import { EmptyState } from "./ui";
import { FlowEvidenceDetails } from "./flow-evidence";

type Tab = "chat" | "events" | "artifacts" | "logs";
const MAX_VISIBLE_MESSAGES = 42;

export function WorkspacePanel({
  compact = false,
  snapshot,
  selectedAgentId,
  selectedStepInstanceId,
  liveLog,
  connectionError = null,
  messageLimit,
  onRequestOlderMessages
}: {
  compact?: boolean;
  snapshot: DashboardSnapshot;
  selectedAgentId: string | null;
  selectedStepInstanceId: string | null;
  liveLog: AgentLogTail | null;
  connectionError?: Error | null;
  messageLimit: number;
  onRequestOlderMessages: () => void;
}) {
  const [tab, setTab] = useState<Tab>("chat");
  const agent = snapshot.agents.find((candidate) => candidate.agent_id === selectedAgentId) ?? snapshot.agents[0] ?? null;
  const agentId = agent?.agent_id ?? null;
  const native = useNativeQuestions(tab === "chat" && !!agent?.backend.startsWith("codex-"))?.filter(group =>
    group.agentId === agentId || group.activityId === "codex:" + agent?.backend_handle?.thread_id);
  const requests = (snapshot.user_questions ?? []).filter(question => question.agent_id === agentId);
  const flowSteps = agentFlowSteps(snapshot, agentId);
  const selectedStep =
    flowSteps.find((step) => step.step_instance_id === selectedStepInstanceId) ?? flowSteps[0] ?? null;
  const evidence = buildFlowEvidenceView(snapshot, { stepInstanceId: selectedStep?.step_instance_id });
  const currentPhaseEvidence = buildFlowEvidenceView(snapshot, { flowInstanceId: selectedStep?.flow_instance_id });
  const visibleEvidence = currentPhaseEvidence?.decision || currentPhaseEvidence?.continuation ? currentPhaseEvidence : evidence;
  const scopedEvents = useMemo(
    () => filterEventsForSelection(snapshot.latest_events, agentId, selectedStep?.step_instance_id ?? null),
    [agentId, selectedStep?.step_instance_id, snapshot.latest_events]
  );
  const scopedArtifacts = useMemo(
    () => filterArtifactsForSelection(snapshot, agentId, selectedStep?.step_instance_id ?? null),
    [agentId, selectedStep?.step_instance_id, snapshot]
  );

  const refreshPolicy = workspaceRefreshPolicy({
    mcpMode: shouldTryMcpApp(),
    hasAgent: Boolean(agentId),
    hasLiveLog: liveLog?.agent_id === agentId
  });

  const messages = useQuery({
    enabled: refreshPolicy.messagesEnabled,
    queryKey: agentMessagesQueryKey(agentId, messageLimit),
    queryFn: () => fetchAgentMessages(agentId!, messageLimit),
    // A larger history request keeps this agent's last page during an outage;
    // never carry another agent's transcript across a selection change.
    placeholderData: (previous, query) => query?.queryKey[1] === agentId ? previous : undefined,
    refetchInterval: refreshPolicy.messagesRefetchInterval
  });
  const log = useQuery({
    enabled: refreshPolicy.logEnabled,
    queryKey: agentLogQueryKey(agentId),
    queryFn: () => fetchAgentLog(agentId!, 24000),
    refetchInterval: refreshPolicy.logRefetchInterval
  });
  const activeLog = liveLog?.agent_id === agentId ? liveLog : log.data ?? null;
  const messageError = messages.error instanceof Error ? messages.error : messages.error ? new Error(String(messages.error)) : null;
  const logError = log.error instanceof Error ? log.error : log.error ? new Error(String(log.error)) : null;
  const messageReady = messages.status === "success";
  const logReady = !refreshPolicy.logEnabled || log.status === "success" || activeLog !== null;
  const chatLoading = Boolean(agentId) && !connectionError && !messageError && !logError && (!messageReady || !logReady);

  return (
    <section className="workspace-panel flex h-full min-h-0 flex-col bg-white" data-compact={compact ? "true" : "false"}>
      {!compact ? (
        <div className="flex min-h-12 items-center justify-between gap-3 border-b border-black/8 bg-white/72 px-3 py-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-ink-900">{agent?.title ?? "Select an agent"}</div>
            {agent ? <div className="flex flex-wrap items-baseline gap-x-3 text-[11px] text-ink-500"><span>{agentModelLabel(agent)}</span><span>{agentTokenLabel(snapshot.computed_agents.find((item) => item.agent_id === agent.agent_id)?.latest_usage)}</span><AgentCostLabel snapshot={snapshot} agentId={agent.agent_id} /></div> : null}
            <div className="truncate text-[11px] text-ink-400">
              {agent ? (
                <>
                  {compactId(agent.agent_id)}
                  {selectedStep ? ` · instance #${flowStepOrdinal(snapshot, selectedStep)} · ${selectedStep.step_id}` : ""}
                </>
              ) : (
                "No thread selected"
              )}
            </div>
          </div>
          <div className="workspace-tabs flex shrink-0 items-center gap-1">
            <AgentAccess key={agentId} snapshot={snapshot.agent_access?.find(item => item.agent_id === agentId)} />
            <TabButton active={tab === "chat"} icon={MessageSquareText} label="Chat" onClick={() => setTab("chat")} />
            <TabButton active={tab === "events"} icon={ListTree} label="Events" onClick={() => setTab("events")} />
            <TabButton active={tab === "artifacts"} icon={Files} label="Artifacts" onClick={() => setTab("artifacts")} />
            <TabButton active={tab === "logs"} icon={ScrollText} label="Logs" onClick={() => setTab("logs")} />
          </div>
        </div>
      ) : null}
      {visibleEvidence?.available ? <div className="shrink-0 px-3 py-2"><FlowEvidenceDetails view={visibleEvidence} /></div> : null}
      {tab === "chat" && (requests.length || native?.length) ? (
        <div className="chat-questions"><QuestionCards requests={requests} native={native} /></div>
      ) : null}
      <div className="min-h-0 flex-1">
        {tab === "chat" ? (
          <div className="agent-chat h-full min-h-0">
            <ChatView
              agentId={agentId}
              artifacts={scopedArtifacts}
              events={scopedEvents}
              log={activeLog}
              selectedStep={selectedStep}
              messages={messages.data ?? []}
              permissions={(snapshot.permission_requests ?? []).filter(request => request.agent_id === agentId)}
              onRequestOlder={onRequestOlderMessages}
              requestedLimit={messageLimit}
              compact
              error={connectionError ?? messageError ?? logError}
              loading={chatLoading}
              showSidecar={false}
            />
          </div>
        ) : tab === "events" ? (
          <EventsTable events={scopedEvents} />
        ) : tab === "artifacts" ? (
          <ArtifactsView artifacts={scopedArtifacts} />
        ) : (
          <LogView log={activeLog} />
        )}
      </div>
      {tab === "chat" && agentId && !shouldTryMcpApp() && <ReplyBox agentId={agentId}/>}
    </section>
  );
}

function TabButton({
  active,
  icon: Icon,
  label,
  onClick
}: {
  active: boolean;
  icon: typeof MessageSquareText;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      className={[
        "workspace-tab-button inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition",
        active ? "border-ink-900 bg-ink-900 text-white" : "border-black/10 bg-white text-ink-500 hover:text-ink-900"
      ].join(" ")}
      onClick={onClick}
      type="button"
    >
      <Icon className="size-3.5" />
      <span className="workspace-tab-label whitespace-nowrap">{label}</span>
    </button>
  );
}

function filterEventsForSelection(
  events: EventRecord[],
  agentId: string | null,
  stepInstanceId: string | null
): EventRecord[] {
  const agentEvents = agentId ? events.filter((event) => event.agent_id === agentId || !event.agent_id) : events;
  return stepInstanceId ? agentEvents.filter((event) => eventReferencesFlowStep(event, stepInstanceId)) : agentEvents;
}

function filterArtifactsForSelection(
  snapshot: DashboardSnapshot,
  agentId: string | null,
  stepInstanceId: string | null
): ArtifactRecord[] {
  if (stepInstanceId) {
    return snapshot.artifacts.filter((artifact) => artifactReferencesFlowStep(snapshot, artifact, stepInstanceId));
  }
  const agentArtifacts = agentId
    ? snapshot.artifacts.filter((artifact) => artifact.agent_id === agentId)
    : snapshot.artifacts;
  return agentArtifacts;
}

function scopeMessagesToStep(messages: AgentMessage[], stepInstanceId: string | null): AgentMessage[] {
  if (!stepInstanceId) return messages;

  const steps = messages.map(message => messageFlowSteps(message.metadata));
  if (!steps.some(ids => ids.has(stepInstanceId))) return messages;
  return messages.filter((_, index) => !steps[index].size || steps[index].has(stepInstanceId));
}

function messageFlowSteps(value: unknown, ids = new Set<string>()): Set<string> {
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      if ((key === "step_instance_id" || key === "stepInstanceId") && typeof nested === "string") ids.add(nested);
      else messageFlowSteps(nested, ids);
    }
  }
  return ids;
}

export function ChatView({
  agentId,
  artifacts,
  events,
  log,
  selectedStep,
  messages,
  onRequestOlder,
  requestedLimit,
  compact,
  error,
  loading,
  showSidecar,
  permissions = []
}: {
  agentId: string | null;
  artifacts: ArtifactRecord[];
  events: EventRecord[];
  log: AgentLogTail | null;
  selectedStep: FlowStepInstanceRecord | null;
  messages: AgentMessage[];
  onRequestOlder?: () => void;
  requestedLimit: number;
  compact: boolean;
  error: Error | null;
  loading: boolean;
  showSidecar: boolean;
  permissions?: PermissionRequest[];
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const conversation = JSON.stringify([agentId, selectedStep?.step_instance_id]);
  const previousConversationRef = useRef(conversation);
  const previousBlocksRef = useRef<TranscriptBlock[]>([]);
  const isAtBottomRef = useRef(true);
  const [windowStart, setWindowStart] = useState(0);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const blocks = useMemo(() => {
    const transcript = buildTranscript(scopeMessagesToStep(messages, selectedStep?.step_instance_id ?? null));
    return log?.tail && !transcript.some(block => block.kind !== "log") ? [runtimeLogBlock(log.tail)] : transcript;
  }, [messages, selectedStep?.step_instance_id, log?.tail]);
  const usingStructuredMessages = blocks.some(block => block.kind !== "log");
  const maxWindowStart = Math.max(0, blocks.length - MAX_VISIBLE_MESSAGES);
  const hasMoreServerHistory = Boolean(onRequestOlder) && messages.length >= requestedLimit && requestedLimit < MAX_AGENT_MESSAGE_LIMIT;
  const visibleStart = Math.min(windowStart, maxWindowStart);
  const visibleBlocks = blocks.slice(visibleStart, visibleStart + MAX_VISIBLE_MESSAGES);
  const hiddenBefore = visibleStart;
  const hiddenAfter = Math.max(0, blocks.length - visibleStart - visibleBlocks.length);
  const todoItems = useMemo(() => extractTodoItems(blocks), [blocks]);
  const hasActivePermission = permissions.some(request => ["pending", "submitting", "sent"].includes(request.state));
  const pendingKey = permissions.filter(request => request.state === "pending").map(request => request.request_id).join(":");

  const scheduleScrollToBottom = (behavior: ScrollBehavior = "auto") => {
    // The message list and the Todo overlay both change height after a new
    // turn renders, so wait two frames before measuring the final scrollHeight.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const node = scrollRef.current;
        if (!node) {
          return;
        }
        node.scrollTo({ top: node.scrollHeight, behavior });
        isAtBottomRef.current = true;
        setShowScrollToBottom(false);
      });
    });
  };

  useEffect(() => {
    const previousBlocks = previousBlocksRef.current;
    const conversationChanged = previousConversationRef.current !== conversation;
    const firstLoad = previousBlocks.length === 0 && blocks.length > 0;

    if (conversationChanged || firstLoad || (blocks.length < previousBlocks.length && isAtBottomRef.current)) {
      setWindowStart(maxWindowStart);
      isAtBottomRef.current = true;
      setShowScrollToBottom(false);
      scheduleScrollToBottom();
    } else if (blocks !== previousBlocks && isAtBottomRef.current) {
      setWindowStart(maxWindowStart);
      scheduleScrollToBottom();
    } else if (windowStart > maxWindowStart) {
      setWindowStart(maxWindowStart);
    }

    previousConversationRef.current = conversation;
    previousBlocksRef.current = blocks;
  }, [conversation, blocks, maxWindowStart, windowStart]);

  useEffect(() => {
    if (pendingKey && isAtBottomRef.current) scheduleScrollToBottom();
  }, [pendingKey]);

  if (blocks.length === 0 && error && !hasActivePermission) {
    // Connection state belongs in the compact header, never over the chat.
    return null;
  }

  if (blocks.length === 0 && loading && !hasActivePermission) {
    return <EmptyState detail="Loading messages and runtime output." title="Loading thread" />;
  }

  if (blocks.length === 0 && !hasActivePermission) {
    return <EmptyState detail="No messages or log tail are available for this agent yet." title="Quiet thread" />;
  }

  const showOlder = () => {
    isAtBottomRef.current = false;
    if (visibleStart > 0) {
      setWindowStart(Math.max(0, visibleStart - Math.floor(MAX_VISIBLE_MESSAGES * 0.75)));
      return;
    }
    if (hasMoreServerHistory) {
      onRequestOlder?.();
    }
  };

  const showNewer = () => {
    const start = Math.min(maxWindowStart, visibleStart + Math.floor(MAX_VISIBLE_MESSAGES * 0.75));
    setWindowStart(start);
    if (start === maxWindowStart) scheduleScrollToBottom();
  };

  const jumpToLatest = () => {
    setWindowStart(maxWindowStart);
    isAtBottomRef.current = true;
    setShowScrollToBottom(false);
    scheduleScrollToBottom("smooth");
  };

  return (
    <div className="thread-grid h-full min-h-0" data-compact={compact || undefined} data-has-todo={todoItems.length > 0 ? "true" : "false"}>
      <div
        className="agent-scroll min-h-0 overflow-auto border-r border-black/8 bg-[linear-gradient(180deg,rgba(255,255,255,0.88),rgba(249,250,251,0.72))] p-4"
        onScroll={(event) => {
          const node = event.currentTarget;
          const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight <= 48;
          isAtBottomRef.current = atBottom && hiddenAfter === 0;
          setShowScrollToBottom(hiddenAfter > 0 || (!atBottom && node.scrollHeight > node.clientHeight + 48));
        }}
        ref={scrollRef}
      >
        <div className="chat-transcript-frame">
          <HistoryWindowControl
            count={hiddenBefore}
            label={hasMoreServerHistory && visibleStart === 0 ? "Load older thread history" : "Show older loaded messages"}
            onClick={showOlder}
            visible={hiddenBefore > 0 || hasMoreServerHistory}
          />
          <Transcript artifacts={artifacts} blocks={visibleBlocks} permissions={permissions} />
          <HistoryWindowControl
            count={hiddenAfter}
            label="Show newer messages"
            onClick={showNewer}
            visible={hiddenAfter > 0}
          />
        </div>
      </div>
      {showScrollToBottom || hiddenAfter > 0 ? (
        <button
          aria-label="Jump to latest message"
          className="codex-scroll-to-bottom"
          onClick={jumpToLatest}
          title="Jump to latest message"
          type="button"
        >
          <ArrowDown className="size-4" />
        </button>
      ) : null}
      {showSidecar ? (
        <ThreadSidecar
          artifacts={artifacts}
          events={events.slice(0, 6)}
          loadedCount={blocks.length}
          log={log}
          requestedLimit={requestedLimit}
          selectedStep={selectedStep}
          source={usingStructuredMessages ? "structured" : blocks.length > 0 ? "log" : "empty"}
          visibleCount={visibleBlocks.length}
        />
      ) : null}
      {todoItems.length > 0 ? <TodoOverlay items={todoItems} /> : null}
    </div>
  );
}

function HistoryWindowControl({
  count,
  label,
  onClick,
  visible
}: {
  count: number;
  label: string;
  onClick: () => void;
  visible: boolean;
}) {
  if (!visible) {
    return null;
  }
  return (
    <button
      className="mx-auto inline-flex items-center gap-2 rounded-md border border-black/10 bg-white/84 px-3 py-1.5 text-[11px] font-medium text-ink-500 shadow-hairline transition hover:border-black/20 hover:text-ink-900"
      onClick={onClick}
      type="button"
    >
      {label}
      {count > 0 ? <span className="rounded bg-black/5 px-1.5 py-0.5 text-[10px]">{count}</span> : null}
    </button>
  );
}

interface TodoItem {
  id: string;
  label: string;
  status: "completed" | "active" | "pending";
}

function extractTodoItems(blocks: TranscriptBlock[]): TodoItem[] {
  const items = new Map<string, TodoItem>();
  for (const turn of blocks) {
    for (const part of turn.parts) {
      const records = todoRecordsFromText(part.text);
      const tool = readToolActivity(part.metadata);
      if (tool && ["plan", "update_plan", "todo_list", "todowrite"].includes(tool.name)) {
        collectTodoRecords(tool.input, records);
      }
      for (const record of records) {
        const id = record.id || record.label;
        if (id) {
          items.set(id, record);
        }
      }
    }
  }
  return [...items.values()];
}

function todoRecordsFromText(text: string): TodoItem[] {
  const records: TodoItem[] = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const match = /^\s*(?:[-*]\s*)?(?:\[\s*([xX✓✔])\s*\]|\[\s*[-~]\s*\]|\[\s*\])\s+(.+?)\s*$/.exec(line);
    if (!match) {
      continue;
    }
    records.push({
      id: match[2],
      label: match[2],
      status: match[1] ? "completed" : "pending"
    });
  }

  const inputStart = text.search(/\binput\s*:/i);
  const jsonStart = inputStart >= 0 ? text.indexOf("{", inputStart) : text.indexOf("{");
  const jsonEnd = text.lastIndexOf("}");
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      collectTodoRecords(JSON.parse(text.slice(jsonStart, jsonEnd + 1)), records);
    } catch {
      // Tool output is best-effort; malformed or truncated JSON should not
      // prevent the conversation from rendering.
    }
  }
  return records;
}

function collectTodoRecords(value: unknown, records: TodoItem[], path = "todo"): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectTodoRecords(item, records, `${path}-${index}`));
    return;
  }
  if (!value || typeof value !== "object") {
    return;
  }

  const record = value as Record<string, unknown>;
  const label = firstString(record.step, record.content, record.label, record.title, record.text, record.description);
  if (label) {
    const id = firstString(record.id, record.todo_id, record.todoId) ?? label;
    records.push({ id, label, status: normalizeTodoStatus(record.status, record.completed) });
  }
  for (const [key, nested] of Object.entries(record)) {
    if (key.toLowerCase().includes("todo") || key === "items" || key === "tasks" || key === "plan") {
      collectTodoRecords(nested, records, `${path}-${key}`);
    }
  }
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

function normalizeTodoStatus(status: unknown, completed: unknown): TodoItem["status"] {
  if (completed === true || /^(?:complete|completed|done)$/i.test(String(status ?? ""))) {
    return "completed";
  }
  if (/^(?:active|in[_ -]?progress|running|doing)$/i.test(String(status ?? ""))) {
    return "active";
  }
  return "pending";
}

function TodoOverlay({ items }: { items: TodoItem[] }) {
  const completed = items.filter((item) => item.status === "completed").length;
  return (
    <aside className="codex-todo-panel" aria-label="Todo list">
      <div className="codex-todo-heading">
        <span>TODO</span>
        <span>
          {completed}/{items.length}
        </span>
      </div>
      <div className="codex-todo-items">
        {items.map((item) => (
          <div className={`codex-todo-item codex-todo-item-${item.status}`} key={item.id}>
            <span aria-hidden="true" className="codex-todo-marker">
              {item.status === "completed" ? "✓" : item.status === "active" ? "•" : "○"}
            </span>
            <span>{item.label}</span>
          </div>
        ))}
      </div>
    </aside>
  );
}

function ThreadSidecar({
  artifacts,
  events,
  loadedCount,
  log,
  requestedLimit,
  selectedStep,
  source,
  visibleCount
}: {
  artifacts: ArtifactRecord[];
  events: EventRecord[];
  loadedCount: number;
  log: AgentLogTail | null;
  requestedLimit: number;
  selectedStep: FlowStepInstanceRecord | null;
  source: "structured" | "log" | "empty";
  visibleCount: number;
}) {
  const imageArtifacts = artifacts.filter((artifact) => isImageArtifact(artifact.path)).slice(0, 4);
  return (
    <aside className="thread-sidecar agent-scroll min-h-0 overflow-auto bg-white/70 p-3">
      <div className="flex flex-col gap-3">
        <div className="rounded-lg border border-black/10 bg-white p-3 shadow-hairline">
          <div className="flex items-center gap-2 text-xs font-semibold text-ink-800">
            <Clock3 className="size-3.5 text-ink-400" />
            Live Tail
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] text-ink-500">
            {selectedStep ? (
              <>
                <span>instance</span>
                <span className="truncate text-right font-medium text-ink-800">{selectedStep.step_id}</span>
              </>
            ) : null}
            <span>visible</span>
            <span className="text-right font-medium text-ink-800">{visibleCount}</span>
            <span>loaded</span>
            <span className="text-right font-medium text-ink-800">{loadedCount}</span>
            <span>requested</span>
            <span className="text-right font-medium text-ink-800">{requestedLimit}</span>
            <span>bytes</span>
            <span className="text-right font-medium text-ink-800">{log?.bytes ?? 0}</span>
            <span>source</span>
            <span className="truncate text-right font-medium text-ink-800">
              {source === "structured" ? "OpenCode messages" : source === "log" ? "runtime log" : "waiting"}
            </span>
          </div>
        </div>

        <div className="rounded-lg border border-black/10 bg-white p-3 shadow-hairline">
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-ink-800">
            <ImageIcon className="size-3.5 text-ink-400" />
            Inline Media
          </div>
          {imageArtifacts.length === 0 ? (
            <div className="rounded-md border border-dashed border-black/10 bg-canvas-50 px-2 py-2 text-[11px] text-ink-400">
              No image artifacts for this agent.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {imageArtifacts.map((artifact) => (
                <a
                  className="group overflow-hidden rounded-md border border-black/10 bg-canvas-50"
                  href={artifactImageUrl(artifact.artifact_id)}
                  key={artifact.artifact_id}
                  target="_blank"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img alt={artifact.label} className="aspect-square w-full object-cover transition group-hover:scale-[1.03]" src={artifactImageUrl(artifact.artifact_id)} />
                </a>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-black/10 bg-white p-3 shadow-hairline">
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-ink-800">
            <ListTree className="size-3.5 text-ink-400" />
            Recent Events
          </div>
          <div className="flex flex-col gap-1.5">
            {events.length === 0 ? (
              <div className="rounded-md border border-dashed border-black/10 bg-canvas-50 px-2 py-2 text-[11px] text-ink-400">
                No recent events.
              </div>
            ) : (
              events.map((event) => (
                <div className="rounded-md border border-black/8 bg-canvas-50 px-2 py-1.5" key={event.event_id}>
                  <div className="truncate text-[11px] font-semibold text-ink-700">{event.type}</div>
                  <div className="text-[10px] text-ink-400">{formatDateTime(event.created_at)}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}

function EventsTable({ events }: { events: EventRecord[] }) {
  const rows = events;
  const columns = useMemo<ColumnDef<EventRecord>[]>(
    () => [
      { header: "Time", accessorFn: (row) => formatDateTime(row.created_at) },
      { header: "Type", accessorKey: "type" },
      { header: "Agent", accessorFn: (row) => (row.agent_id ? compactId(row.agent_id) : "run") },
      { header: "Payload", accessorFn: (row) => safeJson(row.payload).slice(0, 160) }
    ],
    []
  );
  const table = useReactTable({ columns, data: rows, getCoreRowModel: getCoreRowModel() });
  return (
    <div className="agent-scroll h-full overflow-auto p-3">
      <table className="w-full border-separate border-spacing-0 text-left text-xs">
        <thead>
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => (
                <th className="sticky top-0 border-b border-black/10 bg-white/95 px-2 py-2 text-[11px] uppercase tracking-[0.08em] text-ink-400" key={header.id}>
                  {flexRender(header.column.columnDef.header, header.getContext())}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr className="hover:bg-canvas-50" key={row.id}>
              {row.getVisibleCells().map((cell) => (
                <td className="max-w-[28rem] border-b border-black/5 px-2 py-2 align-top text-ink-600" key={cell.id}>
                  <span className="line-clamp-2">{flexRender(cell.column.columnDef.cell, cell.getContext())}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ArtifactsView({ artifacts }: { artifacts: ArtifactRecord[] }) {
  const rows = artifacts;
  if (rows.length === 0) {
    return <EmptyState detail="Registered artifacts and supported image previews appear here." title="No artifacts" />;
  }
  return (
    <div className="agent-scroll grid h-full auto-rows-min grid-cols-1 gap-3 overflow-auto p-3 md:grid-cols-2 xl:grid-cols-3">
      {rows.map((artifact) => (
        <div className="rounded-lg border border-black/10 bg-white p-3 shadow-hairline" key={artifact.artifact_id}>
          <div className="flex items-start gap-2">
            {isImageArtifact(artifact.path) ? (
              <FileImage className="mt-0.5 size-4 shrink-0 text-ink-400" />
            ) : (
              <FileText className="mt-0.5 size-4 shrink-0 text-ink-400" />
            )}
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-ink-800">{artifact.label}</div>
              <div className="truncate text-[11px] text-ink-400">{artifact.path}</div>
            </div>
          </div>
          {isImageArtifact(artifact.path) ? (
            <a
              className="mt-3 block overflow-hidden rounded-md border border-black/8 bg-canvas-50"
              href={artifactImageUrl(artifact.artifact_id)}
              target="_blank"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img alt={artifact.label} className="aspect-video w-full object-cover" src={artifactImageUrl(artifact.artifact_id)} />
            </a>
          ) : (
            <div className="mt-3 rounded-md border border-dashed border-black/10 bg-canvas-50 px-3 py-2 text-[11px] leading-4 text-ink-500">
              Registered file artifact. Use the path above to inspect it from the local machine.
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function isImageArtifact(path: string): boolean {
  return /\.(?:png|jpe?g|gif|webp|svg)$/i.test(path);
}

function LogView({ log }: { log: AgentLogTail | null }) {
  if (!log?.tail) {
    return <EmptyState detail="The selected backend has not exposed a log tail yet." title="No live log" />;
  }
  return (
    <div className="agent-scroll h-full overflow-auto bg-[#10151a] p-3">
      <pre className="whitespace-pre-wrap text-xs leading-5 text-[#d8e6e1]">{log.tail}</pre>
    </div>
  );
}
