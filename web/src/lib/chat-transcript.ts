import { mergeToolMessages, readToolActivity } from "./tool-activity";
import type { AgentMessage } from "./types";

export type TranscriptMessage = Pick<AgentMessage, "id" | "role" | "text" | "created_at" | "metadata">;

interface TranscriptPart extends TranscriptMessage {
  id: string;
  text: string;
}

export type TranscriptBlock =
  | { id: string; kind: "message"; role: "user" | "assistant" | "system"; parts: TranscriptPart[] }
  | { id: string; kind: "tools" | "reasoning" | "log"; parts: TranscriptPart[] };

const toolTypes = new Set(["tool", "tool_call", "tool_result", "toolCall", "toolResult", "function_call", "function_call_output"]);

function blockKind(message: TranscriptMessage, hasTool: boolean): TranscriptBlock["kind"] {
  const { role, metadata } = message;
  if (metadata?.source === "opencode-log-tail") return "log";
  if (role === "tool" || hasTool || toolTypes.has(String(metadata?.type)) || toolTypes.has(String(metadata?.kind))) return "tools";
  if (metadata?.type === "reasoning" || metadata?.kind === "reasoning") return "reasoning";
  return "message";
}

function textKey(text: string) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return (hash >>> 0).toString(36);
}

function nativeMessageKey(message: TranscriptMessage) {
  const { messageId, sessionId } = message.metadata ?? {};
  return typeof messageId === "string" && messageId ? [sessionId, messageId].join(":") : null;
}

export function buildTranscript(messages: TranscriptMessage[]): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  const usedKeys = new Map<string, number>();
  for (const message of mergeToolMessages(messages)) {
    const text = typeof message.text === "string" ? message.text : "";
    const tool = readToolActivity(message.metadata);
    if (!text.trim() && !tool) continue;

    const role = message.role === "user" || message.role === "system" ? message.role : "assistant";
    const kind = blockKind(message, tool !== null);
    const key = message.id ?? tool?.call_id ?? `${role}:${textKey(text)}`;
    const count = usedKeys.get(key) ?? 0;
    usedKeys.set(key, count + 1);
    const part = { ...message, id: `${key}:${count}`, text };
    const previous = blocks.at(-1);
    const messageKey = nativeMessageKey(part);
    // Keep an assistant update between two tool batches at its original position.
    if (previous?.kind === "tools" && kind === "tools") {
      previous.parts.push(part);
    } else if (previous?.kind === "message" && kind === "message" && previous.role === role
      && messageKey && nativeMessageKey(previous.parts[0]) === messageKey) {
      previous.parts.push(part);
    } else {
      blocks.push(kind === "message" ? { id: part.id, kind, role, parts: [part] } : { id: part.id, kind, parts: [part] });
    }
  }
  return blocks;
}

export function runtimeLogBlock(text: string): TranscriptBlock {
  return { id: "runtime-log", kind: "log", parts: [{ id: "runtime-log", text }] };
}
