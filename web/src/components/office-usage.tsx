"use client";

import { useEffect, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownRight, ChartNoAxesColumn, ChevronDown, ChevronLeft, ChevronRight, Clock3, Gauge, Layers3, X } from "lucide-react";
import { agentDefinitionHttp } from "@/lib/api";
import type { ActivityItem } from "@/lib/activity";
import type {
  QuotaMeter, QuotaWindow, UsageDashboard, UsageDays, UsageHarness, UsageScope, UsageTokens, UsageTotals,
} from "../../../mcp/agent-control/src/usage/types";
import { OfficeDialog } from "./office-forms";
import { useConsoleSelection } from "./console-selection";
import sign from "./office-usage-sign.module.css";
import styles from "./office-usage.module.css";

const formatTokens = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const formatQuota = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
const formatCompact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const formatUsd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 3 });
const signAmount = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 });
const formatPercent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const harnessNames: Record<UsageHarness, string> = {
  codex: "Codex Desktop",
  "codex-cli": "Codex CLI",
  "codex-unknown": "Codex · client unknown",
  openchamber: "OpenChamber",
  opencode: "OpenCode",
  "opencode-unknown": "OpenCode / OpenChamber",
  pi: "Pi",
};
const providers: Record<string, string> = {
  openai: "ChatGPT / Codex", "github-copilot": "GitHub Copilot", "opencode-go": "OpenCode Go",
};
const fieldNames: Record<keyof UsageTokens, string> = {
  input: "Input", output: "Output", cacheRead: "Cache read", cacheWrite: "Cache write", reasoning: "Reasoning",
};

export type OfficeUsageSelection = UsageScope & { threadName?: string; projectName?: string; client?: "codex" };

function useUsage(scope: OfficeUsageSelection, days: UsageDays = 7, page = 0) {
  const query = new URLSearchParams({ days: String(days), page: String(page) });
  for (const key of ["client", "companyId", "departmentId", "botId", "threadId", "projectId"] as const) {
    if (scope[key]) query.set(key, scope[key]);
  }
  const search = query.toString();
  return useQuery({
    queryKey: ["office", "usage", search],
    queryFn: ({ signal }) => agentDefinitionHttp<UsageDashboard>("/api/control/usage?" + search, { signal }),
    staleTime: 60_000, refetchInterval: 90_000, retry: false, placeholderData: keepPreviousData,
  });
}

function useLimits(client?: "codex") {
  const search = client ? "?client=" + client : "";
  return useQuery({
    queryKey: ["office", "usage", "limits", client ?? "all"],
    queryFn: ({ signal }) => agentDefinitionHttp<{ observedAt: number; meters: QuotaMeter[] }>("/api/control/usage/limits" + search, { signal }),
    staleTime: 60_000, refetchInterval: 90_000, retry: false,
  });
}

function remainingPercent(window: QuotaWindow) {
  if (window.percent === undefined || !window.percentKind) return;
  const percentage = window.percentKind === "remaining" ? window.percent : 100 - window.percent;
  return Math.max(0, Math.min(100, percentage));
}

function displayedTokens(total: UsageTotals, key: keyof UsageTokens) {
  const count = total.tokens[key];
  return count === undefined ? "—" : (total.partial.includes(key) ? "≥ " : "") + formatTokens.format(count);
}

function displayedCost(total: UsageTotals, formatter = formatUsd) {
  const amount = total.estimatedUsd;
  if (amount === null) return "—";
  if (amount > 0 && amount < .001) return "< " + formatter.format(.001);
  return formatter.format(amount);
}

function displayDate(value: string) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? dateTime.format(timestamp) : undefined;
}

function LimitWindow({ window }: { window: QuotaWindow }) {
  const remaining = remainingPercent(window);
  const reset = window.resetsAt ? displayDate(window.resetsAt) : undefined;
  const units = window.unit === "%" ? "" : " " + window.unit;
  return <div className={styles.window}>
    <div><strong>{window.label}</strong>{remaining !== undefined &&
      <span className={styles.remaining}>{formatPercent.format(remaining / 100)} left</span>}</div>
    {remaining !== undefined && <div className={styles.meterTrack} data-low={remaining <= 15}
      role="meter" aria-label={window.label + " remaining"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={remaining}>
      <i style={{ width: remaining + "%" }} />
    </div>}
    {(window.remaining !== undefined || window.used !== undefined || window.limit !== undefined || reset) &&
      <div className={styles.windowMeta}>
        {window.remaining !== undefined && <span>{formatQuota.format(window.remaining) + units} left</span>}
        {window.used !== undefined && <span>{formatQuota.format(window.used) + units} used</span>}
        {window.limit !== undefined && <span>{formatQuota.format(window.limit) + units} limit</span>}
        {reset && <span><Clock3 size={12} /> Resets {reset}</span>}
      </div>}
  </div>;
}

function AccountLimits() {
  const limits = useLimits();
  return <section className={styles.limits} aria-labelledby="office-account-limits">
    <div className={styles.sectionTitle}><Gauge size={17} /> <h3 id="office-account-limits">Account limits</h3></div>
    <p>Limits reported by the active Codex account and connected OpenChamber providers.</p>
    {limits.isPending && <p role="status">Reading account limits…</p>}
    {limits.isError && <p role="alert">Account limits are unavailable. <button onClick={() => void limits.refetch()}>Retry</button></p>}
    {limits.data && <div className={styles.meters}>
      {limits.data.meters.map(meter => <article key={meter.id} className={styles.account}>
        <h4>{meter.providerLabel ?? providers[meter.provider] ?? meter.provider}{meter.plan && <small>{meter.plan}</small>}</h4>
        {meter.accountLabel && <div className={styles.accountLabel}>{meter.accountLabel}</div>}
        {meter.windows.map((window, index) => <LimitWindow key={window.label + index} window={window} />)}
        {meter.status !== "available" && <span className={styles.unavailable}>{meter.status === "partial" ? "Partial coverage" : "Unavailable"}</span>}
        {meter.note && <p className={styles.accountNote}>{meter.note}</p>}
      </article>)}
    </div>}
  </section>;
}

export function OfficeUsageBillboard({ selection, label, onDetails }: {
  selection: OfficeUsageSelection; label: string; onDetails: () => void;
}) {
  const usage = useUsage(selection);
  const limits = useLimits("codex");
  const account = limits.data?.meters.find(meter => meter.provider === "openai");
  const window = account?.windows.find(item => remainingPercent(item) !== undefined);
  const remaining = window && remainingPercent(window);
  const total = usage.isPlaceholderData ? undefined : usage.data?.totals;
  const pending = usage.isPending || usage.isPlaceholderData;
  const reset = window?.resetsAt && displayDate(window.resetsAt);
  const quota = remaining === undefined ? (limits.isPending ? "…" : "—") : formatPercent.format(remaining / 100);
  const limitedCoverage = usage.data?.coverage.some(source => source.status === "partial");
  function compact(key: "input" | "output") {
    const value = total?.tokens[key];
    return value === undefined ? pending ? "…" : "—" : (limitedCoverage || total?.partial.includes(key) ? "≥ " : "") + formatCompact.format(value);
  }
  return <aside className={sign.mount} aria-label="Codex limits and usage">
    <button className={sign.billboard} type="button" onClick={onDetails}
      aria-labelledby="codex-sign-brand codex-sign-action" aria-describedby="codex-sign-reading">
      <span className={sign.brand} id="codex-sign-brand" translate="no">
        <span lang="ja" aria-hidden="true">コーデックス</span><strong>Codex</strong>
      </span>
      <span className={sign.display} id="codex-sign-reading">
        <span className={sign.account}>
          <strong className={sign.quota}>{quota}</strong>
          <span className={sign.window}>
            {window ? window.label + " left" : "Account quota"}
            {reset && <time dateTime={window?.resetsAt}>Resets {reset}</time>}
          </span>
        </span>
        <span className={sign.caption}>
          <strong title={label}>{label}</strong>
          <span>7 days</span>
        </span>
        <span className={sign.counts}>
          <span title={total ? displayedTokens(total, "input") : undefined}>Input <strong>{compact("input")}</strong></span>
          <span title={total ? displayedTokens(total, "output") : undefined}>Output <strong>{compact("output")}</strong></span>
          <span>API USD <strong>{total?.partialEstimate && total.estimatedUsd !== null ? "≈ " : ""}{total ? displayedCost(total, signAmount) : pending ? "…" : "—"}</strong></span>
        </span>
      </span>
      <span className={sign.action} id="codex-sign-action"><span className="sr-only">View details</span><ChevronRight size={16} aria-hidden="true"/></span>
    </button>
  </aside>;
}

function TokenBreakdown({ total }: { total: UsageTotals }) {
  return <dl className={styles.breakdown}>{(Object.keys(fieldNames) as (keyof UsageTokens)[]).map(field =>
    <div key={field}><dt>{fieldNames[field]}</dt><dd>{displayedTokens(total, field)}</dd></div>)}</dl>;
}

export function OfficeUsage({ selection, sessions, onClose }: {
  selection: OfficeUsageSelection; sessions?: readonly ActivityItem[]; onClose?: () => void;
}) {
  const [scope, setScope] = useState<OfficeUsageSelection>(selection);
  const [days, setDays] = useState<UsageDays>(7);
  const [view, setView] = useState<"models" | "threads">("models");
  const [page, setPage] = useState(0);
  const usage = useUsage({ ...scope, client: selection.client }, days, page);
  const { setConnection, registerRefresh } = useConsoleSelection();
  const queryClient = useQueryClient();
  // A contextual dialog leaves the host screen in charge of the toolbar.
  useEffect(() => {
    if (!onClose) setConnection(usage.isError ? "offline" : usage.isPending ? "connecting" : "live");
  }, [onClose, usage.isError, usage.isPending, setConnection]);
  useEffect(() => {
    if (!onClose) return registerRefresh(() => {
      void queryClient.refetchQueries({ queryKey: ["office", "usage"], type: "active" });
    });
  }, [onClose, queryClient, registerRefresh]);
  const directory = usage.data;
  const result = usage.isPlaceholderData ? undefined : directory;
  const departments = directory?.departments.filter(department => department.companyId === scope.companyId);
  const bots = directory?.bots.filter(bot => bot.companyId === scope.companyId && bot.departmentId === scope.departmentId);
  const sessionNames = new Map(sessions?.map(item => [item.id.replace(/^codex-cli:/, "codex:"), item.name]));
  function select(next: OfficeUsageSelection) {
    setScope(next);
    setPage(0);
  }
  const content = (
    <div className={styles.content}>
      <AccountLimits />
      <section className={styles.usage} aria-labelledby="office-observed-usage">
        <div className={styles.sectionTitle}><ChartNoAxesColumn size={17} /> <h3 id="office-observed-usage">{selection.client ? "Observed Codex usage" : "Observed usage"}</h3></div>
        <div className={styles.filters}>
          <div className={styles.period} aria-label="Usage period" role="group">
            {([1, 7, 30] as const).map(daysOption => <button key={daysOption} type="button" aria-pressed={days === daysOption}
              onClick={() => { setDays(daysOption); setPage(0); }}>{daysOption === 1 ? "24 hours" : daysOption + " days"}</button>)}
          </div>
          {directory && <div className={styles.selects}>
            <label>Company<select aria-label="Company" value={scope.companyId ?? ""} onChange={event => select({ companyId: event.target.value || undefined })}>
              <option value="">All sessions</option>
              {directory.companies.map(company => <option value={company.id} key={company.id}>{company.name}</option>)}
              <option value="unassigned">Outside companies</option>
            </select></label>
            {!!departments?.length && <label>Department<select aria-label="Department" value={scope.departmentId ?? ""}
              onChange={event => select({ companyId: scope.companyId, departmentId: event.target.value || undefined })}>
              <option value="">All departments</option>
              {departments.map(department => <option value={department.id} key={department.id}>{department.name}</option>)}
            </select></label>}
            {!!bots?.length && <label>Agent<select aria-label="Agent" value={scope.botId ?? ""} onChange={event =>
              select({ companyId: scope.companyId, departmentId: scope.departmentId, botId: event.target.value || undefined })}>
              <option value="">All agents</option>
              {bots.map(bot => <option value={bot.id} key={bot.id}>{bot.name}</option>)}
            </select></label>}
          </div>}
        </div>
        {scope.projectId && <div className={styles.threadScope}>
          <span>Project <strong>{scope.projectName ?? "Selected project"}</strong></span>
          <button type="button" aria-label="Clear project filter" onClick={() => select({ ...scope, projectId: undefined, projectName: undefined })}><X size={15}/></button>
        </div>}
        {scope.threadId && <div className={styles.threadScope}>
          <span>Thread <strong>{scope.threadName || result?.threads[0]?.title || scope.threadId}</strong></span>
          <button type="button" aria-label="Clear thread filter" onClick={() => select({ ...scope, threadId: undefined, threadName: undefined })}>
            <X size={15} />
          </button>
        </div>}
        {(usage.isPending || usage.isPlaceholderData) && <p role="status" className={styles.message}>Reading token counts from local sessions…</p>}
        {usage.isError && <p role="alert" className={styles.message}>Local usage is unavailable. <button onClick={() => void usage.refetch()}>Retry</button></p>}
        {result && <>
          <dl className={styles.summary}>
            <div><dt>Input tokens</dt><dd>{displayedTokens(result.totals, "input")}</dd></div>
            <div><dt>Output tokens</dt><dd>{displayedTokens(result.totals, "output")}</dd></div>
            <div><dt>API equivalent · USD</dt><dd>{displayedCost(result.totals)}
              {result.totals.estimatedUsd !== null && result.totals.partialEstimate && <small>Partial</small>}</dd></div>
          </dl>
          <p className={styles.explanation}>The API equivalent uses reference rates for measurable tokens. Cache counts are part of input, and reasoning is part of output.</p>
          <div className={styles.resultsTop}>
            <div className={styles.period} role="group" aria-label="Usage breakdown">
              <button type="button" aria-pressed={view === "models"} onClick={() => setView("models")}>Models</button>
              <button type="button" aria-pressed={view === "threads"} onClick={() => setView("threads")}>Threads</button>
            </div>
            <span>{formatTokens.format(result.threadCount)} {result.threadCount === 1 ? "thread" : "threads"}</span>
          </div>
          {!result.threadCount && <p className={styles.message}>No token counts available for this scope and period.</p>}
          {view === "models" && result.models.length > 0 && <div className={styles.rows}>
            <div className={styles.rowHeader}><span>Model & client</span><span>Input</span><span>Output</span><span>API USD</span></div>
            {result.models.map(row => <details className={styles.rowDetails} key={row.key}>
              <summary className={styles.row}>
                <span className={styles.identity}><ChevronDown size={14} /><span><strong>{row.model ?? "Unknown model"}</strong>
                  <small>{row.provider ? row.provider + " · " : ""}{harnessNames[row.harness]}</small></span></span>
                <span><small>Input</small>{displayedTokens(row, "input")}</span>
                <span><small>Output</small>{displayedTokens(row, "output")}</span>
                <span><small>API USD</small>{displayedCost(row)}</span>
              </summary>
              <div className={styles.expanded}>
                <TokenBreakdown total={row} />
                {row.rate && <p>{row.partialEstimate && "Partial estimate · "}{row.rate.basis}{row.rate.date && " · " + row.rate.date}
                  {row.rate.source.startsWith("https://")
                    ? <> · <a href={row.rate.source} target="_blank" rel="noreferrer">Rates</a></>
                    : " · " + row.rate.source}</p>}
              </div>
            </details>)}
          </div>}
          {view === "threads" && result.threads.length > 0 && <div className={styles.rows}>
            <div className={styles.rowHeader}><span>Thread & client</span><span>Input</span><span>Output</span><span>API USD</span></div>
            {result.threads.map(row => {
              const name = row.title || sessionNames.get(row.threadId) || (row.threadId.length > 28 ? row.threadId.slice(0, 27) + "…" : row.threadId);
              return <button type="button" className={styles.row} title={row.threadId} key={row.threadId}
                aria-label={"Filter to " + name} onClick={() => { select({ ...scope, threadId: row.threadId, threadName: name }); setView("models"); }}>
                <span className={styles.identity}><ArrowDownRight size={14} /><span><strong>{name}</strong><small>{harnessNames[row.harness]} · {dateTime.format(row.latestAt)}</small></span></span>
                <span><small>Input</small>{displayedTokens(row, "input")}</span>
                <span><small>Output</small>{displayedTokens(row, "output")}</span>
                <span><small>API USD</small>{displayedCost(row)}</span>
              </button>;
            })}
            {(page > 0 || result.hasMoreThreads) && <div className={styles.pagination}>
              <button type="button" aria-label="Previous thread page" disabled={page === 0} onClick={() => setPage(current => current - 1)}><ChevronLeft size={18}/></button>
              <span>Page {page + 1}</span>
              <button type="button" aria-label="Next thread page" disabled={!result.hasMoreThreads} onClick={() => setPage(current => current + 1)}><ChevronRight size={18}/></button>
            </div>}
          </div>}
          <details className={styles.coverage}>
            <summary><Layers3 size={15} /> {result.coverage.some(item => item.status !== "available") ? "Partial data coverage" : "Data coverage"} <ChevronDown size={14} /></summary>
            <ul>{result.coverage.map(item => <li key={item.source}><strong>{item.source}</strong>
              <span>{item.status === "available" ? "Available" : item.status === "partial" ? "Partial" : "Unavailable"}{item.note && " · " + item.note}</span>
            </li>)}</ul>
            <p>— means unavailable. ≥ marks a subtotal from the records that reported that field.</p>
            <p>Local snapshot · {dateTime.format(result.observedAt)}</p>
          </details>
        </>}
      </section>
    </div>
  );
  if (onClose) return <OfficeDialog title="Limits & usage" onClose={onClose} className={styles.dialog}>
    {content}
  </OfficeDialog>;
  return <main className={styles.screen} aria-labelledby="usage-title">
    <h1 id="usage-title" data-tauri-drag-region={window.__AGENT_CONTROL_PLATFORM__ === "macos" ? "" : undefined}>Limits &amp; usage</h1>
    {content}
  </main>;
}
