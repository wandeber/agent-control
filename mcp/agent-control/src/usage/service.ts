import { ControllerError } from "../core/errors.js";
import type { UsageAttribution } from "./attribution.js";
import { collectCodexUsage } from "./codex.js";
import { collectLocalUsage } from "./local.js";
import { collectNativeCodexQuotas, collectCodexQuota, collectConnectedProviderQuotas } from "./quotas.js";
import { summarizeUsage } from "./summary.js";
import type { QuotaMeter, UsageDashboard, UsageDays, UsageScope, UsageSourceResult } from "./types.js";

const DAY_MS = 86_400_000;
const CACHE_MS = 60_000;

class UsageCache<T> {
  private cached?: { observedAt: number; value: T };
  private pending?: Promise<{ observedAt: number; value: T }>;

  read(load: (observedAt: number) => Promise<T>) {
    if (this.cached && this.cached.observedAt > Date.now() - CACHE_MS) return Promise.resolve(this.cached);
    if (!this.pending) {
      this.pending = load(Date.now()).then(value => {
        this.cached = { value, observedAt: Date.now() };
        return this.cached;
      }).finally(() => { this.pending = undefined; });
    }
    return this.pending;
  }
}

function filter(query: URLSearchParams): { duration: UsageDays; page: number; scope: UsageScope; codexOnly: boolean } {
  const duration = Number(query.get("days") ?? 7);
  const page = Number(query.get("page") ?? 0);
  const client = query.get("client");
  if ((duration !== 1 && duration !== 7 && duration !== 30) || !Number.isInteger(page) || page < 0 || page > 10000 || (client !== null && client !== "codex")) {
    throw new ControllerError("Choose a supported usage period and page.", "validation");
  }
  const scope: UsageScope = {};
  for (const parameter of ["companyId", "departmentId", "botId", "threadId", "projectId"] as const) {
    const value = query.get(parameter);
    if (!value) continue;
    if (value.length > 512 || /[\u0000-\u001f]/.test(value)) {
      throw new ControllerError("Invalid usage scope.", "validation");
    }
    scope[parameter] = value;
  }
  return { duration, page, scope, codexOnly: client === "codex" };
}

export class UsageDashboardService {
  private readonly codexLimitCache = new UsageCache<QuotaMeter>();
  private readonly nativeCodexLimitsCache = new UsageCache<QuotaMeter[]>();
  private readonly providerLimitsCache = new UsageCache<QuotaMeter[]>();
  private readonly codexCaches: Record<UsageDays, UsageCache<UsageSourceResult>> = { 1: new UsageCache(), 7: new UsageCache(), 30: new UsageCache() };
  private readonly localCaches: Record<UsageDays, UsageCache<UsageSourceResult>> = { 1: new UsageCache(), 7: new UsageCache(), 30: new UsageCache() };

  constructor(private readonly attribution: () => UsageAttribution) {}

  async read(query: URLSearchParams): Promise<UsageDashboard> {
    const { duration, page, scope, codexOnly } = filter(query);
    const since = Date.now() - duration * DAY_MS;
    const readSource = (cache: UsageCache<UsageSourceResult>, collect: (since: number) => Promise<UsageSourceResult>, source: string) =>
      cache.read(now => collect(now - duration * DAY_MS).catch(() => ({
        entries: [], coverage: [{ source, status: "unavailable", note: "The local usage source could not be read." }],
      })));
    const codex = readSource(this.codexCaches[duration], collectCodexUsage, "Codex");
    const sources = await Promise.all(codexOnly ? [codex] : [codex, readSource(this.localCaches[duration], collectLocalUsage, "OpenCode and Pi")]);
    const observedAt = Math.max(...sources.map(source => source.observedAt));
    const attribution = this.attribution();
    return {
      observedAt, since, coverage: sources.flatMap(source => source.value.coverage),
      companies: attribution.companies, departments: attribution.departments, bots: attribution.bots,
      ...summarizeUsage(sources.flatMap(source => source.value.entries), attribution, scope, since, observedAt, page),
    };
  }

  async limits(query: URLSearchParams) {
    const client = query.get("client");
    if (client !== null && client !== "codex") throw new ControllerError("Choose a supported quota client.", "validation");
    if (client === "codex") {
      const { observedAt, value } = await this.codexLimitCache.read(collectCodexQuota);
      return { observedAt, meters: [value] };
    }
    const [native, providers] = await Promise.all([
      this.nativeCodexLimitsCache.read(collectNativeCodexQuotas), this.providerLimitsCache.read(collectConnectedProviderQuotas)
    ]);
    return { observedAt: Math.max(native.observedAt, providers.observedAt), meters: [...native.value, ...providers.value] };
  }
}
