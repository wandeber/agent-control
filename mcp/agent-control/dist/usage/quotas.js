import { stat } from "node:fs/promises";
import { defaultCodexControlSocket, existingCodexControlUrl } from "../adapters/codex-socket.js";
import { record } from "../activity/local.js";
import { CodexAppServerClient } from "../adapters/codex-thread-adapter.js";
import { collectConnectedProviderQuotas } from "./openchamber-quotas.js";
export { collectConnectedProviderQuotas };
const CODEX = { id: "codex-account", provider: "openai", source: "Codex app-server account/rateLimits/read",
    accountLabel: "Active ChatGPT account on the local Codex server" };
const CODEX_PLANS = new Map([
    ["free", "Free"], ["go", "Go"], ["plus", "Plus"], ["pro", "Pro"], ["prolite", "Pro Lite"],
    ["team", "Team"], ["business", "Business"], ["enterprise", "Enterprise"], ["edu", "Edu"]
]);
function unavailable(note) {
    const { id, provider, source } = CODEX;
    return { id, provider, source, status: "unavailable", windows: [], note };
}
function percentUsed(label, value, reset, resetUnit) {
    const percent = typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
    const date = typeof reset === "number" && reset > 0 ? new Date(reset * resetUnit) : undefined;
    const resetsAt = date && Number.isFinite(date.valueOf()) ? date.toISOString() : undefined;
    if (percent === undefined && !resetsAt)
        return;
    return { label, unit: "%", ...(percent === undefined ? {} : { percent, percentKind: "used" }), resetsAt };
}
function codexWindowName(minutes, fallback) {
    if (typeof minutes !== "number" || !Number.isSafeInteger(minutes) || minutes <= 0)
        return fallback;
    if (minutes === 7 * 24 * 60)
        return "Weekly";
    if (minutes % (24 * 60) === 0)
        return `${minutes / (24 * 60)}-day`;
    if (minutes % 60 === 0)
        return `${minutes / 60}-hour`;
    return `${minutes}-minute`;
}
function codexWindows(payload) {
    const result = record(payload);
    const byId = record(result?.rateLimitsByLimitId);
    // The legacy snapshot repeats one bucket from the keyed response.
    const buckets = byId && Object.keys(byId).length ? Object.entries(byId) : [["codex", result?.rateLimits]];
    return buckets.flatMap(([bucketId, value], index) => {
        const bucket = record(value);
        return ["primary", "secondary"].flatMap(name => {
            const meter = record(bucket?.[name]);
            if (!meter)
                return [];
            const duration = codexWindowName(meter.windowDurationMins, name === "primary" ? "Primary" : "Secondary");
            const window = percentUsed(bucketId === "codex" ? duration : `Additional limit ${index + 1} · ${duration}`, meter.usedPercent, meter.resetsAt, 1000);
            return window ? [window] : [];
        });
    });
}
async function readCodexAccount(client) {
    const result = record(await client.requestConnected("account/read", { refreshToken: false }));
    return record(result?.account);
}
export async function collectCodexQuota() {
    // Use the explicit installed socket path, so the shared client never launches a fallback daemon.
    const endpoint = defaultCodexControlSocket();
    const endpointStat = await stat(endpoint).catch(() => undefined);
    if (!endpointStat || (process.platform !== "win32" && !endpointStat.isSocket()))
        return unavailable("The local Codex control socket is unavailable.");
    const client = new CodexAppServerClient(existingCodexControlUrl(endpoint), undefined, undefined, ":memory:");
    const signal = AbortSignal.timeout(6000);
    const close = () => client.close();
    signal.addEventListener("abort", close, { once: true });
    try {
        await client.initialize();
        signal.throwIfAborted();
        const authModes = new Set();
        const planTypes = new Set();
        client.onNotification(notification => {
            if (notification.method !== "account/updated")
                return;
            const update = record(notification.params);
            authModes.add(update?.authMode);
            if (update?.planType != null)
                planTypes.add(update.planType);
        });
        const account = await readCodexAccount(client);
        if (account?.type !== "chatgpt")
            return unavailable("The local Codex server reports no active ChatGPT account.");
        const planType = account.planType;
        const plan = typeof planType === "string" ? CODEX_PLANS.get(planType.toLowerCase()) : undefined;
        const windows = codexWindows(await client.requestConnected("account/rateLimits/read", null));
        if (authModes.size) {
            // A late account notification can be the initial snapshot. Compare the owner in memory only.
            const current = await readCodexAccount(client);
            const compatible = [...authModes].every(mode => mode === "chatgpt" || mode === "chatgptAuthTokens")
                && [...planTypes].every(observed => observed === planType);
            const sameAccount = typeof account.email === "string" && account.email.length > 0
                && typeof planType === "string" && planType.length > 0
                && current?.type === account.type && current.email === account.email && current.planType === planType;
            if (!compatible || !sameAccount)
                return unavailable("The local Codex account changed while reading its limits.");
        }
        if (!windows.length)
            return unavailable("The local Codex server returned no usage windows for this account.");
        const status = windows.every(window => window.percent !== undefined && window.resetsAt) ? "available" : "partial";
        return { ...CODEX, plan, status, windows };
    }
    catch {
        return unavailable("The local Codex server could not read the ChatGPT account limits.");
    }
    finally {
        signal.removeEventListener("abort", close);
        close();
    }
}
export async function collectQuotaMeters() {
    const [codex, connected] = await Promise.all([collectCodexQuota(), collectConnectedProviderQuotas()]);
    return [codex, ...connected];
}
