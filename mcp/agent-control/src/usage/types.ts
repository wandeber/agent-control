export type UsageHarness = "codex" | "codex-cli" | "codex-unknown" | "pi" | "openchamber" | "opencode" | "opencode-unknown";
export type UsageAvailability = "available" | "partial" | "unavailable";

export interface UsageTokens {
  /** Total input, including cached input, when all required counters are known. */
  input?: number;
  /** Total output, including reasoning, when all required counters are known. */
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
}

export interface UsageRecord extends UsageTokens {
  id: string;
  sessionId: string;
  timestamp: number;
  harness: UsageHarness;
  provider?: string;
  model?: string;
  projectId?: string;
  /** Set only when the token categories are comparable to API billing. */
  priceable?: boolean;
}

export interface UsageCoverage {
  source: string;
  status: UsageAvailability;
  note?: string;
}

export interface UsageSourceResult {
  entries: UsageRecord[];
  coverage: UsageCoverage[];
}

export interface QuotaWindow {
  label: string;
  unit: string;
  used?: number;
  limit?: number;
  remaining?: number;
  percent?: number;
  percentKind?: "used" | "remaining";
  resetsAt?: string;
}

export interface QuotaMeter extends UsageCoverage {
  id: string;
  provider: string;
  providerLabel?: string;
  accountLabel?: string;
  plan?: string;
  windows: QuotaWindow[];
}

export type UsageDays = 1 | 7 | 30;

export interface UsageScope {
  companyId?: string;
  departmentId?: string;
  botId?: string;
  threadId?: string;
  projectId?: string;
}

export interface UsageTotals {
  tokens: UsageTokens;
  /** Categories with a known subtotal but missing values in some records. */
  partial: (keyof UsageTokens)[];
  estimatedUsd: number | null;
  partialEstimate: boolean;
}

export interface UsageModelRow extends UsageTotals {
  key: string;
  model?: string;
  provider?: string;
  harness: UsageHarness;
  threads: number;
  rate?: { source: string; basis: string; date?: string };
}

export interface UsageThreadRow extends UsageTotals, UsageScope {
  threadId: string;
  title?: string;
  harness: UsageHarness;
  latestAt: number;
}

export interface UsageDashboard {
  observedAt: number;
  since: number;
  totals: UsageTotals;
  models: UsageModelRow[];
  threads: UsageThreadRow[];
  threadCount: number;
  hasMoreThreads: boolean;
  coverage: UsageCoverage[];
  companies: { id: string; name: string }[];
  departments: { id: string; companyId: string; name: string }[];
  bots: { id: string; companyId: string; departmentId: string; name: string }[];
}
