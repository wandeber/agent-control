import { constants } from "node:fs";
import { open, readdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { jsonRecord, localDb, record } from "../activity/local.js";
import { runsRuntimeRoot } from "../core/paths.js";
function counter(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function sum(...parts) {
    if (parts.some(part => part === undefined))
        return;
    return counter(parts.reduce((total, part) => total + part, 0));
}
function identifier(value) {
    return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_./:@+-]{0,199}$/.test(value) ? value : undefined;
}
// Project token metadata in SQLite. In particular, do not select content, title,
// tool results, credentials, or the whole assistant message object.
function* openCodeRows(db, since) {
    const hasTable = db.prepare("select 1 from sqlite_master where type='table' and name=?");
    const legacy = hasTable.get("message") && hasTable.get("session");
    const native = hasTable.get("session_message") && hasTable.get("session_v2");
    if (!legacy && !native)
        throw new Error("Unsupported OpenCode database schema");
    for (const version of [2, 1]) {
        if (version === 2 ? !native : !legacy)
            continue;
        const message = version === 2 ? "session_message" : "message";
        const session = version === 2 ? "session_v2" : "session";
        const role = version === 2 ? "m.type in ('assistant','compaction')" : "json_extract(m.data,'$.role')='assistant'";
        const mirrored = version === 1 && native ? "and not exists (select 1 from session_message n where n.id=m.id)" : "";
        const model = version === 2 ? "$.model.id" : "$.modelID";
        const provider = version === 2 ? "$.model.providerID" : "$.providerID";
        // Both formats preserve the original message time when forking. Copied
        // usage predates the new session even when the fork assigns new row IDs.
        yield* db.prepare(`select m.id, m.session_id, json_extract(m.data,'${model}') as model,
      json_extract(m.data,'${provider}') as provider,
      coalesce(json_extract(m.data,'$.time.completed'), m.time_updated) as timestamp,
      json_extract(m.data,'$.tokens.input') as input,
      json_extract(m.data,'$.tokens.output') as output,
      json_extract(m.data,'$.tokens.cache.read') as cacheRead,
      json_extract(m.data,'$.tokens.cache.write') as cacheWrite,
      json_extract(m.data,'$.tokens.reasoning') as reasoning
      from ${message} m join ${session} s on s.id=m.session_id
      where ${role} and m.time_updated>=? and json_valid(m.data)
      and coalesce(json_extract(m.data,'$.time.created'), m.time_created)>=s.time_created
      ${mirrored}`).iterate(since);
    }
}
function collectOpenCode(since) {
    const source = "OpenCode / OpenChamber";
    const path = process.env.AGENT_CONTROL_OPENCODE_DB ??
        join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode", "opencode.db");
    const entries = [];
    let omitted = false;
    try {
        const db = localDb(path);
        try {
            for (const row of openCodeRows(db, since)) {
                const timestamp = counter(row.timestamp);
                const id = identifier(row.id), sessionId = identifier(row.session_id);
                if (!id || !sessionId || !timestamp || timestamp < since)
                    continue;
                const input = counter(row.input), output = counter(row.output), reasoning = counter(row.reasoning);
                const cacheRead = counter(row.cacheRead), cacheWrite = counter(row.cacheWrite);
                if (![input, output, reasoning, cacheRead, cacheWrite].some(value => value && value > 0)) {
                    omitted = true;
                    continue;
                }
                // OpenCode's projection separates cached input and visible output.
                // It can normalize unavailable details to zero and rescale prompt
                // buckets for context accounting. Keep observed usage without pricing it.
                entries.push({
                    id: `opencode:${id}`, sessionId: `openchamber:${sessionId}`, timestamp, harness: "opencode-unknown",
                    model: identifier(row.model), provider: identifier(row.provider),
                    input: sum(input, cacheRead, cacheWrite), output: sum(output, reasoning),
                    cacheRead: cacheRead || undefined, cacheWrite: cacheWrite || undefined, reasoning: reasoning || undefined
                });
            }
        }
        finally {
            db.close();
        }
    }
    catch {
        return { entries, coverage: [{ source, status: entries.length ? "partial" : "unavailable",
                    note: "The supported local OpenCode history could not be fully read." }] };
    }
    return { entries, coverage: [{ source, status: "partial",
                note: "Shared history does not identify the client. OpenCode token projections may reflect context size." +
                    (omitted ? " Rows without confirmed token counts were skipped." : "") }] };
}
async function piSessionDirectory() {
    const home = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
    let directory = process.env.PI_CODING_AGENT_SESSION_DIR;
    if (!directory) {
        try {
            const sessionDir = jsonRecord(await readFile(join(home, "settings.json"), "utf8"))?.sessionDir;
            if (typeof sessionDir === "string")
                directory = sessionDir;
        }
        catch { /* Optional Pi settings. */ }
    }
    if (directory?.startsWith("~/"))
        return join(homedir(), directory.slice(2));
    return directory && isAbsolute(directory) ? directory : join(home, "sessions");
}
async function contents(path) {
    try {
        return await readdir(path, { withFileTypes: true });
    }
    catch (error) {
        if (error.code === "ENOENT")
            return;
        throw error;
    }
}
async function* piFiles(root, listing) {
    for (const entry of listing) {
        const path = join(root, entry.name);
        if (entry.isFile() && entry.name.endsWith(".jsonl"))
            yield path;
        if (!entry.isDirectory())
            continue;
        for (const file of (await contents(path)) ?? []) {
            if (file.isFile() && file.name.endsWith(".jsonl"))
                yield join(path, file.name);
        }
    }
}
async function* piManagedRoots() {
    const root = runsRuntimeRoot();
    const listing = await contents(root);
    if (!listing)
        return;
    const managed = await realpath(root);
    for (const run of listing) {
        if (!run.isDirectory())
            continue;
        const agents = join(managed, run.name, "agents");
        for (const agent of (await contents(agents)) ?? []) {
            if (!agent.isDirectory())
                continue;
            const path = join(agents, agent.name, "pi-rpc", "pi", "sessions");
            const resolved = await realpath(path).catch(error => {
                if (error.code !== "ENOENT")
                    throw error;
            });
            // Follow no symlink within the managed run path.
            if (resolved === path)
                yield path;
        }
    }
}
function time(value) {
    return typeof value === "string" ? counter(Date.parse(value)) : counter(value);
}
function piUsage(row, sessionId, timestamp) {
    const id = identifier(row.id);
    if (!id)
        return;
    const message = row.type === "message" ? record(row.message) : undefined;
    if (row.type === "message" && (message?.role !== "assistant" || message.stopReason === "pending"))
        return;
    if (!message && !["usage", "compaction", "branch_summary"].includes(String(row.type)))
        return;
    const used = record((message ?? row).usage);
    if (!used)
        return;
    const read = counter(used.cacheRead), write = counter(used.cacheWrite), uncached = counter(used.input);
    const output = counter(used.output), reasoning = counter(used.reasoning);
    if (![uncached, output, read, write].some(value => value && value > 0))
        return;
    const input = sum(uncached, read, write);
    const total = sum(input, output);
    const validReasoning = reasoning === undefined || (output !== undefined && reasoning <= output);
    const provider = identifier((message ?? row).provider), model = identifier((message ?? row).model);
    return {
        id: `pi:${sessionId}:${id}`, sessionId: `pi:${sessionId}`, timestamp, harness: "pi", provider, model,
        // Pi counts reasoning inside output and its retention split inside cacheWrite.
        input, output, cacheRead: read, cacheWrite: write,
        reasoning: validReasoning ? reasoning : undefined,
        priceable: !!(provider && model && validReasoning && total !== undefined && counter(used.totalTokens) === total &&
            (used.cacheWrite1h === undefined || used.cacheWrite1h === 0) &&
            (used.imageOutput === undefined || used.imageOutput === 0))
    };
}
async function readPiFile(path, since, entries) {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.mtimeMs < since)
            return;
        const lines = createInterface({ input: file.createReadStream({ autoClose: false, encoding: "utf8" }), crlfDelay: Infinity });
        let header;
        for await (const line of lines) {
            const row = jsonRecord(line);
            if (!header) {
                const id = identifier(row?.id);
                if (!id || row?.type !== "session" || row.version !== 3)
                    throw new Error("Unsupported Pi session");
                const forkedAt = typeof row.parentSession === "string" ? time(row.timestamp) : undefined;
                if (typeof row.parentSession === "string" && forkedAt === undefined)
                    throw new Error("Unsupported Pi fork");
                header = { id, forkedAt };
                continue;
            }
            const when = time(row?.timestamp);
            if (!row || when === undefined || when < since || (header.forkedAt !== undefined && when < header.forkedAt))
                continue;
            const usage = piUsage(row, header.id, when);
            if (usage)
                entries.set(usage.id, usage);
        }
    }
    finally {
        await file.close();
    }
}
async function collectPi(since) {
    const source = "Pi";
    const entries = new Map();
    let readable = false, partial = false;
    async function collectRoot(root) {
        try {
            const listing = await contents(root);
            if (!listing)
                return;
            readable = true;
            for await (const path of piFiles(root, listing)) {
                try {
                    await readPiFile(path, since, entries);
                }
                catch (error) {
                    if (error.code !== "ENOENT")
                        partial = true;
                }
            }
        }
        catch {
            partial = true;
        }
    }
    await collectRoot(await piSessionDirectory());
    try {
        for await (const root of piManagedRoots())
            await collectRoot(root);
    }
    catch {
        partial = true;
    }
    const coverage = readable
        ? { source, status: partial ? "partial" : "available", ...(partial ? { note: "Some Pi session logs could not be read." } : {}) }
        : { source, status: "unavailable", note: "No readable standalone or managed Pi session directory was found." };
    return { entries: [...entries.values()], coverage: [coverage] };
}
export async function collectLocalUsage(since) {
    const openCode = collectOpenCode(since);
    const pi = await collectPi(since);
    return { entries: [...openCode.entries, ...pi.entries], coverage: [...openCode.coverage, ...pi.coverage] };
}
