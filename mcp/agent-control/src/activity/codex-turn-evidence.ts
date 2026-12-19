import { record } from "./local.js";

export type RolloutRow = { type: string; timestamp?: string; payload?: Record<string, unknown> };
export type TurnStatus = "inProgress" | "completed" | "interrupted" | "failed";
export interface RolloutTurn {
  id?: string;
  status: TurnStatus;
  at: number;
  since: number;
  boundary: number;
  kind: "boundary" | "item";
}

const boundaries = new Map<string, TurnStatus>([
  ["task_started", "inProgress"], ["task_complete", "completed"], ["turn_aborted", "interrupted"],
]);

/** Use turn IDs carried by the harness. A large tool result can push the start out of the tail. */
export function rolloutTurn(rows: RolloutRow[], threadId: string, indexUpdatedAt: number, now: number): RolloutTurn | undefined {
  let latestItem: RolloutTurn | undefined;
  let latestLegacyToolAt = 0;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index], event = row.payload;
    if (!event || (event.thread_id != null && event.thread_id !== threadId)) continue;
    const at = row.timestamp === undefined ? indexUpdatedAt : Date.parse(row.timestamp);
    if (!Number.isFinite(at) || at > now + 60_000) continue;
    if (row.type === "response_item" && event.thread_id == null && row.timestamp !== undefined
      && !record(event.internal_chat_message_metadata_passthrough)?.turn_id && typeof event.call_id === "string") {
      latestLegacyToolAt = Math.max(latestLegacyToolAt, at);
    }
    if (row.type !== "event_msg") continue;
    const id = typeof event.turn_id === "string" && event.turn_id ? event.turn_id : undefined;
    const status = event.type === "task_complete" && event.error ? "failed" : boundaries.get(String(event.type));
    if (status) {
      // An item written after the matching completion is still part of the finished turn.
      if (latestItem && id && latestItem.id !== id && latestItem.since > at) return latestItem;
      const progressAt = latestItem?.id === id ? latestItem?.at : undefined;
      return { id, status, since: at, at: status === "inProgress" ? Math.max(at, progressAt ?? 0, latestLegacyToolAt) : at,
        boundary: index, kind: "boundary" };
    }
    if (!latestItem && id && event.thread_id === threadId && row.timestamp !== undefined
      && (event.type === "item_started" || event.type === "item_completed")) {
      const item = record(event.item);
      const since = event.started_at_ms;
      if (typeof item?.id === "string" && typeof since === "number" && Number.isFinite(since) && since > 0 && since <= at + 1000) {
        latestItem = { id, status: "inProgress", since, at, boundary: -1, kind: "item" };
      }
    }
  }
  return latestItem;
}
