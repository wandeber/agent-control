import { isPublic, record } from "./local.js";
import type { ActivityTask } from "./types.js";

export function taskList(rows: unknown, textKey: "step" | "content"): ActivityTask[] | undefined {
  if (!Array.isArray(rows)) return;
  return rows.slice(0, 100).flatMap(value => {
    const row = record(value);
    const text = row?.[textKey];
    if (!row || !isPublic(row) || typeof text !== "string" || !text.trim()) return [];
    const status = row.status === "in_progress" || row.status === "inProgress" ? "inProgress"
      : row.status === "pending" || row.status === "completed" || row.status === "cancelled" ? row.status : "unknown";
    return [{ text: text.trim().slice(0, 500), status }];
  });
}
