import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { originalPermissions } from "../activity/codex-chat.js";
import { realpathSync } from "node:fs";
import { codexActivityHomes, codexQuotaStops } from "../activity/codex.js";
import { record } from "../activity/local.js";
import { cliQueueState, queueCliMessage, resolveCliContinuity } from "../adapters/attached-cli-bridge.js";
import { hasRolloutWriter } from "../adapters/cli-writer.js";
import { boundAccount, codexOwnerKey, withCodexAccount } from "../adapters/codex-account.js";
import { readCodexSession } from "../adapters/codex-session.js";
import { defaultCodexControlSocket, existingCodexControlUrl } from "../adapters/codex-socket.js";
import { CodexAppServerClient } from "../adapters/codex-thread-adapter.js";
import { agentConversationThreadId, supervisorState } from "../core/agent-conversation-identity.js";
import { readCodexAccount } from "./quotas.js";
const continuation = "Continue the interrupted task in this same conversation from its last checkpoint. Check what already succeeded before taking any further action. Keep the original instructions and permissions.";
/** A reset time is a hint, never permission to retry. Check the actual bucket
 * and every exhausted window. Team plans can exhaust included usage and then
 * report a separate premium-credit failure until included usage resets. */
export function hasRecoveredQuota(payload, failure, now = Date.now()) {
    const result = record(payload);
    const keyed = record(result?.rateLimitsByLimitId);
    const buckets = keyed && Object.keys(keyed).length ? keyed : { codex: result?.rateLimits };
    const usable = (bucket) => bucket && !bucket.rateLimitReachedType &&
        bucket.spendControlReached !== true && !record(bucket.individualLimit)?.reached;
    const available = (window) => {
        const w = record(window);
        return typeof w?.usedPercent === "number" && w.usedPercent >= 0 && w.usedPercent < 100 &&
            typeof w.resetsAt === "number" && Number.isFinite(w.resetsAt) && w.resetsAt * 1000 > now;
    };
    const ready = (name) => {
        const bucket = record(buckets[name]);
        if (!usable(bucket))
            return false;
        const windows = [bucket?.primary, bucket?.secondary].filter(w => w != null);
        if (windows.length)
            return windows.every(available);
        const credits = record(bucket?.credits);
        return credits?.unlimited === true || credits?.hasCredits === true;
    };
    for (const exhausted of failure.exhaustedWindows) {
        const [id, window] = exhausted.split("/");
        if (!ready(id) || !available(record(buckets[id])?.[window]))
            return false;
    }
    if (failure.bucket === "premium" && !buckets.premium && failure.exhaustedWindows.some(w => w.startsWith("codex/"))) {
        return ready("codex");
    }
    return ready(failure.bucket);
}
async function currentQuota(account, failure) {
    return withCodexAccount(account.id, async (client, binding, snapshot) => {
        const quota = await client.requestConnected("account/rateLimits/read", null);
        const after = await readCodexAccount(client);
        if (after.origin !== snapshot.origin || after.plan !== snapshot.plan || after.account?.type !== "chatgpt" ||
            codexOwnerKey(after.workspace, after.user) !== binding.owner || !hasRecoveredQuota(quota, failure))
            return;
        return snapshot;
    }, account);
}
function sameOwner(current, expected) {
    if (!current.owner || !expected.owner || current.workspace !== expected.workspace || current.origin !== expected.origin ||
        current.plan !== expected.plan)
        return false;
    if (current.user)
        return current.user === expected.user;
    // Older Desktop sockets report only account ID and email for personal plans.
    return ["free", "go", "plus", "pro", "prolite"].includes(current.plan ?? "") && !!current.email && current.email === expected.email;
}
async function continueDesktop(session, account, snapshot, claim) {
    const client = new CodexAppServerClient(existingCodexControlUrl(defaultCodexControlSocket(account.home)), undefined, undefined, ":memory:");
    const timer = setTimeout(() => client.close(), 10_000);
    try {
        await client.initialize();
        if (!sameOwner(await readCodexAccount(client), snapshot))
            return;
        const threadId = session.id;
        const response = record(await client.requestConnected("thread/read", { threadId, includeTurns: false }));
        const thread = record(response?.thread);
        if (thread?.id !== threadId || thread.source !== "vscode" || thread.cwd !== session.cwd || thread.path !== session.path ||
            thread.parentThreadId || thread.attachedToThreadId || thread.ephemeral || thread.modelProvider !== "openai" ||
            thread.model !== session.model)
            return;
        const status = record(thread.status)?.type;
        if (status !== "idle" && status !== "notLoaded")
            return;
        const turns = record(await client.requestConnected("thread/turns/list", { threadId, limit: 1, sortDirection: "desc" }));
        const latest = Array.isArray(turns?.data) && record(turns.data[0]);
        if (!latest || latest.id !== session.turnId || latest.status !== "failed" || !sameOwner(await readCodexAccount(client), snapshot))
            return;
        if (status === "notLoaded") {
            const permissions = originalPermissions(session);
            if (!permissions || hasRolloutWriter(session.path))
                return;
            const resumed = record(await client.requestConnected("thread/resume", { threadId, cwd: session.cwd,
                model: session.model, modelProvider: session.modelProvider, excludeTurns: true }));
            const current = record(resumed?.thread);
            if (!current || current.id !== threadId || current.path !== session.path || current.cwd !== session.cwd ||
                current.canAcceptDirectInput !== true || record(current.status)?.type !== "idle" ||
                resumed?.approvalPolicy !== permissions.approvalPolicy || !isDeepStrictEqual(resumed.sandbox, permissions.sandbox) ||
                !sameOwner(await readCodexAccount(client), snapshot)) {
                await client.requestConnected("thread/unsubscribe", { threadId }).catch(() => undefined);
                return;
            }
        }
        else if (thread.canAcceptDirectInput !== true)
            return;
        if (!claim())
            return;
        await client.requestConnected("turn/start", { threadId, clientUserMessageId: randomUUID(), model: session.model,
            ...(session.effort ? { effort: session.effort } : {}), input: [{ type: "text", text: continuation, text_elements: [] }] });
    }
    finally {
        clearTimeout(timer);
        client.close();
    }
}
function managedOwner(store, id, account, session) {
    const owners = store.listAgents({ includeUnregistered: true }).filter(agent => {
        if (!["codex-cli", "codex-session", "codex-thread"].includes(agent.backend) || ["observer", "orchestrator"].includes(agent.role ?? ""))
            return false;
        const binding = boundAccount(agent.backend_handle);
        if (binding && binding.home !== account.home)
            return false;
        return agentConversationThreadId({ ...agent, unregistered_at: null }) === id;
    });
    if (!owners.length)
        return null;
    const [agent] = owners;
    const data = agent.backend_handle;
    if (owners.length !== 1 || !data || agent.unregistered_at || data.cancel_requested || data.recoverable_interrupt ||
        data.flow_instance_id || data.bridge_grant_id || data.remote_session || data.prefer_app_server ||
        agent.backend === "codex-thread" || !["running", "failed", "blocked"].includes(agent.status) ||
        Number(data.manual_stop_at) >= (session.turnStartedAt ?? session.quotaFailure.at) ||
        (boundAccount(data) && boundAccount(data)?.owner !== account.owner) ||
        (agent.model && agent.model !== session.model))
        return false;
    const run = store.db.prepare("select status from runs where run_id=?").get(agent.run_id);
    if (!run || ["stopping", "stopped", "paused", "cancelled"].includes(run.status))
        return false;
    if (agent.backend === "codex-cli" && supervisorState(agent)?.status !== "failed")
        return false;
    if (agent.backend === "codex-session" && !data.cli_continuity)
        return false;
    return agent;
}
/** Desktop and the shared MCP service coordinate through SQLite. The receipt is committed before
 * dispatch so a crash with uncertain acceptance cannot duplicate the turn. */
export class CodexQuotaRecovery {
    store;
    controller;
    timer;
    active;
    closed = false;
    since;
    constructor(store, controller, now = Date.now()) {
        this.store = store;
        this.controller = controller;
        store.db.exec(`create table if not exists codex_quota_watch (id integer primary key, since integer not null);
      create table if not exists codex_quota_resumes (thread_id text not null, turn_id text not null,
        claimed_at integer not null, primary key(thread_id,turn_id))`);
        // Installing the watcher must not restart old work the operator has already replaced.
        store.db.prepare("insert or ignore into codex_quota_watch values (1,?)").run(now);
        this.since = store.db.prepare("select since from codex_quota_watch where id=1").pluck().get();
    }
    start() {
        const tick = () => {
            this.active = this.poll().catch(() => { }).finally(() => {
                if (!this.closed)
                    this.timer = setTimeout(tick, 60_000).unref();
            });
        };
        this.timer = setTimeout(tick, 5000).unref();
    }
    async poll() {
        // Share one scan per minute even while both local services are active.
        const now = Date.now();
        const won = this.store.db.prepare(`insert into codex_quota_watch values (2,?)
      on conflict(id) do update set since=excluded.since where since<=? or since>?`).run(now, now - 55_000, now);
        if (won.changes)
            await this.check();
    }
    async close() {
        this.closed = true;
        clearTimeout(this.timer);
        await this.active;
    }
    async check() {
        for (const scope of await codexActivityHomes()) {
            if (this.closed)
                return;
            if (!scope.accountId)
                continue;
            let stops;
            try {
                stops = codexQuotaStops(scope, this.since);
            }
            catch {
                continue;
            }
            for (const stop of stops) {
                if (this.closed)
                    return;
                try {
                    await this.recover(scope, stop);
                }
                catch { /* No fallback login or speculative redispatch. */ }
            }
        }
    }
    async recover(scope, stop) {
        const db = this.store.db;
        if (db.prepare("select 1 from codex_quota_resumes where thread_id=? and turn_id=?").get(stop.id, stop.turn))
            return;
        const home = realpathSync(scope.home);
        const session = readCodexSession(stop.id, home);
        const failure = session?.quotaFailure;
        if (!session?.owner || !session.turnStartedAt || !failure || failure.turn !== stop.turn || !(failure.at >= this.since && failure.at <= Date.now()) ||
            session.path !== stop.path || !session.model || session.model !== stop.model || session.modelProvider !== "openai" ||
            session.cwd !== stop.cwd || session.source !== stop.source || session.status !== "failed" ||
            session.messages.some(m => m.role === "user" && m.text === continuation && Date.parse(m.created_at ?? "") >= (session.turnStartedAt ?? 0)))
            return;
        const account = { home, id: scope.accountId, owner: session.owner };
        const agent = managedOwner(this.store, stop.id, account, session);
        if (agent === false)
            return;
        const snapshot = await currentQuota(account, failure);
        if (!snapshot || this.closed)
            return;
        const claim = () => {
            const current = readCodexSession(stop.id, home);
            if (this.closed || current?.quotaFailure?.turn !== stop.turn || current.owner !== session.owner ||
                current.model !== session.model || current.path !== session.path || current.lastIndex !== session.lastIndex ||
                !codexQuotaStops(scope, this.since).some(s => s.id === stop.id && s.turn === stop.turn))
                return false;
            const owner = managedOwner(this.store, stop.id, account, session);
            if (owner === false || owner?.agent_id !== agent?.agent_id || owner?.work_generation !== agent?.work_generation)
                return false;
            return db.prepare("insert or ignore into codex_quota_resumes values (?,?,?)").run(stop.id, stop.turn, Date.now()).changes === 1;
        };
        if (session.source === "vscode") {
            if (!agent)
                await continueDesktop(session, account, snapshot, claim);
            return;
        }
        const queue = cliQueueState(stop.id);
        if (queue.pending || queue.uncertain || hasRolloutWriter(session.path))
            return;
        if (agent) {
            if (claim())
                await this.controller.sendMessage(agent.agent_id, continuation, undefined, undefined, { account, turn: stop.turn, startedAt: session.turnStartedAt, model: session.model, effort: session.effort });
        }
        else {
            if (!originalPermissions(session))
                return;
            const continuity = resolveCliContinuity(stop.id, undefined, null, account);
            if (claim())
                queueCliMessage({ ...continuity, quota_turn: stop.turn }, continuation);
        }
    }
}
