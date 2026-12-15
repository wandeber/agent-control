import { request } from "node:http";
import { record } from "../activity/local.js";
const CATALOG = "/api/quota/providers";
const GO = "opencode-go";
const COPILOT = "github-copilot";
const MAX_ADDITIONAL_PROVIDERS = 4;
const MAX_RESPONSE_BYTES = 256 * 1024;
const ACTIVE_CONNECTION = "Active OpenChamber connection";
const GO_WINDOWS = [["5h", "5-hour rolling"], ["weekly", "Weekly"], ["monthly", "Monthly"]];
const COPILOT_PLANS = new Set(["Free", "Pro", "Pro+", "Max", "Business", "Enterprise", "Student"]);
const PERCENT_WINDOWS = [["5h", "5-hour"], ["session", "Session"], ["daily", "Daily"], ["7d", "Weekly"],
    ["weekly", "Weekly"], ["monthly", "Monthly"]];
// OpenChamber's signed-in provider catalog can also contain aliases, extensions and balance-only providers.
const PROVIDER_LABELS = new Map([
    [GO, "OpenCode Go"], [COPILOT, "GitHub Copilot"], ["claude", "Claude"],
    ["cline-pass", "ClinePass"], ["kimi-for-coding", "Kimi for Coding"],
    ["zai-coding-plan", "z.ai"], ["zhipuai-coding-plan", "Zhipu AI Coding Plan"],
    ["minimax-coding-plan", "MiniMax Coding Plan"], ["minimax-cn-coding-plan", "MiniMax Coding Plan (China)"],
    ["ollama-cloud", "Ollama Cloud"]
]);
function providerIdentity(provider) {
    return {
        id: provider === COPILOT ? "github-copilot-account" : `openchamber-${provider}`,
        provider, providerLabel: PROVIDER_LABELS.get(provider), source: `OpenChamber GET /api/quota/${provider}`
    };
}
function unavailable(identity, note) {
    return { ...identity, status: "unavailable", windows: [], note };
}
async function readLocalJson(port, path, signal) {
    const response = await new Promise((resolve, reject) => {
        // Loopback only. No credentials, redirects or shared proxy agent.
        const outgoing = request({ hostname: "localhost", port, path, method: "GET", signal, agent: false,
            headers: { accept: "application/json" } }, resolve);
        outgoing.on("error", reject);
        outgoing.end();
    });
    if (path === CATALOG && response.statusCode === 404) {
        response.destroy();
        return undefined;
    }
    if (response.statusCode !== 200 || !response.headers["content-type"]?.includes("application/json")) {
        response.destroy();
        throw new Error("Quota endpoint did not return JSON.");
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES)
            throw new Error("Quota response exceeded the size limit.");
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function nonNegativeNumber(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
function percentage(value) {
    const percent = nonNegativeNumber(value);
    return percent !== undefined && percent <= 100 ? percent : undefined;
}
function resetTime(value) {
    // OpenChamber's quota formatter uses millisecond epochs or timezone-qualified ISO timestamps.
    const millis = typeof value === "number" && value > 0 ? value
        : typeof value === "string" && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? Date.parse(value) : NaN;
    const time = new Date(millis);
    return Number.isFinite(time.getTime()) ? time.toISOString() : undefined;
}
function percentWindow(label, reading) {
    const remaining = percentage(reading?.remainingPercent);
    const used = percentage(reading?.usedPercent);
    const resetsAt = resetTime(reading?.resetAt);
    const percent = remaining ?? used;
    if (percent === undefined && !resetsAt)
        return;
    return {
        label, unit: "%", resetsAt,
        ...(percent === undefined ? {} : { percent, percentKind: remaining === undefined ? "used" : "remaining" })
    };
}
function copilotQuota(identity, planLabel, reading) {
    const window = percentWindow("AI Credits", reading);
    const credits = record(reading?.credits);
    const used = credits ? nonNegativeNumber(credits.used) : nonNegativeNumber(reading?.creditsUsed);
    const limit = nonNegativeNumber(credits?.limit);
    if (!window && used === undefined && limit === undefined) {
        return unavailable(identity, "OpenChamber returned no GitHub Copilot AI Credits window.");
    }
    const plan = typeof planLabel === "string" && planLabel.startsWith("Copilot ") ? planLabel.slice(8) : undefined;
    const complete = window?.percent !== undefined && window.resetsAt && used !== undefined && limit !== undefined;
    return {
        ...identity, plan: plan && COPILOT_PLANS.has(plan) ? plan : undefined, status: complete ? "available" : "partial",
        windows: [{ label: "AI Credits", ...window, unit: "AI credits", used, limit }],
        note: used !== undefined && limit === undefined && window?.percent === undefined
            ? "OpenChamber reports credits used without a limit or percentage." : undefined
    };
}
async function readProvider(port, provider, configured, signal) {
    const identity = providerIdentity(provider);
    if (!configured)
        return unavailable(identity, "The local OpenChamber quota catalog is unavailable.");
    if (!configured.has(provider))
        return unavailable(identity, "No active provider connection is listed in OpenChamber.");
    const payload = record(await readLocalJson(port, `/api/quota/${provider}`, signal).catch(() => undefined));
    if (payload?.providerId !== provider || payload.ok !== true || payload.configured !== true) {
        return unavailable(identity, "OpenChamber could not read this provider's quota.");
    }
    identity.accountLabel = ACTIVE_CONNECTION;
    const snapshot = record(record(payload.usage)?.windows);
    if (provider === COPILOT)
        return copilotQuota(identity, payload.planLabel, record(snapshot?.premium_interactions));
    const keys = provider === GO ? GO_WINDOWS : PERCENT_WINDOWS;
    const windows = keys.flatMap(([key, label]) => {
        const window = percentWindow(label, record(snapshot?.[key]));
        return window ? [window] : [];
    });
    if (!windows.length)
        return unavailable(identity, "OpenChamber returned no supported quota windows.");
    const complete = (provider !== GO || windows.length === GO_WINDOWS.length)
        && windows.every(window => window.percent !== undefined && window.resetsAt);
    return {
        ...identity, status: complete ? "available" : "partial", windows,
        note: provider === GO && !windows.some(window => window.label === "5-hour rolling")
            ? "OpenChamber did not report the 5-hour window." : undefined
    };
}
async function collectConsoleGoQuota(port, signal) {
    const identity = { id: "opencode-go-workspace", provider: GO, providerLabel: PROVIDER_LABELS.get(GO),
        source: "OpenCode GET /api/experimental/usage/limits" };
    try {
        const payload = await readLocalJson(port, "/api/experimental/usage/limits", signal);
        const envelope = record(payload);
        const result = envelope && Object.hasOwn(envelope, "data") ? envelope.data : payload;
        if (result === null)
            return unavailable(identity, "The local OpenCode runtime reports no signed-in Console workspace.");
        const info = record(result);
        if (!record(info?.workspace))
            return unavailable(identity, "The local OpenCode runtime returned no Console workspace information.");
        const go = record(info?.go);
        const windows = GO_WINDOWS.flatMap(([key, label]) => {
            const meter = record(go?.[key === "5h" ? "rolling" : key]);
            const window = percentWindow(label, { usedPercent: meter?.percent, resetAt: meter?.resetsAt });
            return window ? [window] : [];
        });
        if (!windows.length)
            return unavailable(identity, "The connected Console workspace did not report Go usage windows.");
        const complete = windows.length === GO_WINDOWS.length && windows.every(window => window.percent !== undefined && window.resetsAt);
        return { ...identity, accountLabel: "Connected OpenCode Console workspace", status: complete ? "available" : "partial", windows };
    }
    catch {
        return unavailable(identity, "The local OpenCode runtime could not read the Console workspace limits.");
    }
}
export async function collectConnectedProviderQuotas() {
    const port = Number(process.env.AGENT_CONTROL_OPENCHAMBER_PORT ?? 57123);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return [GO, COPILOT].map(provider => unavailable(providerIdentity(provider), "The local OpenChamber endpoint is disabled."));
    }
    const signal = AbortSignal.timeout(5000);
    const result = await readLocalJson(port, CATALOG, signal)
        .then(value => ({ catalog: record(value), missing: value === undefined }))
        .catch(() => ({ catalog: undefined, missing: false }));
    const { catalog } = result;
    const configured = Array.isArray(catalog?.providers) ? new Set(catalog.providers) : undefined;
    const additional = Array.from(PROVIDER_LABELS.keys())
        .filter(provider => provider !== GO && provider !== COPILOT && configured?.has(provider))
        .slice(0, MAX_ADDITIONAL_PROVIDERS);
    // The Console workspace may be a different account. Only use it when the
    // OpenChamber catalog route is absent. A transient failure does not establish that.
    const go = result.missing ? collectConsoleGoQuota(port, signal) : readProvider(port, GO, configured, signal);
    return Promise.all([go, ...[COPILOT, ...additional].map(provider => readProvider(port, provider, configured, signal))]);
}
