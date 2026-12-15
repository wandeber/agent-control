export const AGENT_STATUSES = [
  "planned",
  "queued",
  "starting",
  "running",
  "waiting_for_input",
  "completed",
  "failed",
  "blocked",
  "stopping",
  "stopped",
  "unknown"
] as const;

export type AgentStatus = (typeof AGENT_STATUSES)[number];
