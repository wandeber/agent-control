import { defaultAgentName } from "../agent-names.js";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { belongsToThread, isCliSession } from "../adapters/codex-session.js";
import { isWait } from "../adapters/codex-timeline.js";
import { isPublic, jsonRecord, label, localDb, publicMessage, recentSignal, record, sessionTail } from "./local.js";
import { activityTool, mergeActivityTools } from "./tool-messages.js";
import { codexDeliveries } from "./codex-deliveries.js";
import { DELIVERY_WINDOW_MS } from "./types.js";
function newest(home, prefix) {
    const pattern = new RegExp(`^${prefix}_(\\d+)\\.sqlite$`);
    return readdirSync(home).filter(name => pattern.test(name))
        .sort((a, b) => Number(pattern.exec(b)[1]) - Number(pattern.exec(a)[1]))[0];
}
function codexHome() {
    return process.env.CODEX_HOME ?? join(homedir(), ".codex");
}
export function codexActiveGoalItems() {
    const home = codexHome();
    let db;
    try {
        // Older Codex versions stored Goals in the main index. Once the dedicated
        // database exists, consulting the old copy could revive a paused Goal.
        const file = newest(home, "goals") ?? newest(home, "state");
        if (!file)
            return [];
        db = localDb(join(home, file));
        const rows = db.prepare("select thread_id from thread_goals where status='active'").all();
        return rows.map(({ thread_id }) => `codex:${thread_id}`);
    }
    catch {
        return []; // No Goal metadata in older builds or during a database rotation.
    }
    finally {
        db?.close();
    }
}
const NATIVE_TOOLS = ["sleep", "commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "webSearch", "plan",
    "functionCallOutput", "collabAgentToolCall", "subAgentActivity", "imageView", "imageGeneration"];
const INTERNAL_USER_TEXT = /^\s*(?:# AGENTS\.md instructions|<(?:environment_context|INSTRUCTIONS|user_instructions|developer_instructions|permissions instructions|skills_instructions|turn_aborted|subagent_notification|collaboration_mode)(?:\s|>))/i;
function codexUserMessage(item) {
    const metadata = record(item.internal_chat_message_metadata_passthrough);
    const kinds = metadata?.content_item_kinds;
    const content = Array.isArray(item.content) ? item.content.filter((value, index) => {
        const part = record(value);
        if (!part || typeof part.text !== "string")
            return false;
        if (Array.isArray(kinds) && typeof kinds[index] === "string" && kinds[index] !== "unknown")
            return kinds[index] === "user.text";
        return !INTERNAL_USER_TEXT.test(part.text);
    }) : typeof item.content === "string" && !INTERNAL_USER_TEXT.test(item.content) ? item.content : [];
    const visible = publicMessage("user", content);
    const reply = visible[0]?.text.trim().match(/^<send_user_message_question_reply>([\s\S]+)<\/send_user_message_question_reply>$/);
    if (reply) {
        try {
            const entries = JSON.parse(reply[1]);
            if (Array.isArray(entries) && entries.length && entries.every(entry => typeof entry?.questionItemId === "string" && typeof entry.answer === "string")) {
                return publicMessage("user", entries.map(entry => entry.answer).join("\n"));
            }
        }
        catch { /* Leave ordinary user text untouched. */ }
    }
    return visible;
}
function nativeTool(type, item, id) {
    const tool = { status: item.status, exitCode: item.exitCode, error: item.error };
    switch (type) {
        case "commandExecution": return activityTool({ ...tool, name: "Command", command: item.command, output: item.aggregatedOutput }, id);
        case "fileChange": return activityTool({ ...tool, name: "File changes", output: item.changes }, id);
        case "mcpToolCall":
        case "dynamicToolCall":
            return activityTool({ ...tool, name: item.tool ?? item.name ?? "Tool", input: item.arguments,
                output: item.contentItems ?? item.result }, id);
        case "webSearch": return activityTool({ ...tool, name: "Web search", input: item.query || item.action, output: item.results }, id, "item.completed");
        case "sleep": return activityTool({ ...tool, name: "Wait", input: { durationMs: item.durationMs } }, id, "item.completed");
        case "plan": return activityTool({ ...tool, name: "Plan", output: item.text ?? item.plan }, id, "item.completed");
        case "functionCallOutput": return activityTool({ ...tool, name: item.name ?? "Tool result", output: item.output }, id, "item.completed");
        case "collabAgentToolCall":
        case "subAgentActivity": return activityTool({ ...tool, name: item.tool ?? "Subagent",
            input: item.kind ?? item.agentPath, output: item.agentsStates }, id);
        case "imageView": return activityTool({ ...tool, name: "View image", input: item.path }, id, "item.completed");
        case "imageGeneration": return activityTool({ ...tool, name: "Generate image", input: item.revisedPrompt,
            output: item.savedPath, error: item.failure }, id);
    }
}
function rolloutTool(item, id) {
    const callId = typeof item.call_id === "string" && item.call_id ? item.call_id : id;
    switch (item.type) {
        case "function_call":
        case "custom_tool_call": {
            const input = item.arguments ?? item.input;
            const args = typeof input === "string" ? jsonRecord(input) : record(input);
            return activityTool({ name: item.name ?? "Tool", status: "running", input, command: args?.cmd ?? args?.command }, callId);
        }
        case "function_call_output":
        case "custom_tool_call_output":
            return activityTool({ name: item.name ?? "Tool result", status: item.status, output: item.output }, callId, "item.completed");
        case "web_search_call": return activityTool({ name: "Web search", status: item.status, input: item.action }, id);
        case "local_shell_call": {
            const command = record(item.action)?.command;
            return activityTool({ name: "Command", status: item.status,
                command: Array.isArray(command) ? command.filter(value => typeof value === "string").join(" ") : command }, callId);
        }
        case "image_generation_call": return activityTool({ name: "Generate image", status: item.status,
            input: item.revised_prompt }, id);
    }
}
function messages(history, home, thread, pending, before, includeTools = false) {
    if (history) {
        let db;
        try {
            db = localDb(history);
            const types = ["agentMessage", "userMessage", ...(includeTools ? NATIVE_TOOLS : [])];
            const rows = db.prepare(`select item_type, rollout_ordinal, item_json from thread_items
        where thread_id = ? and rollout_ordinal < ? and item_type in (${types.map(() => "?").join(",")})
        order by rollout_ordinal desc limit 41`).all(thread.id, before ?? Number.MAX_SAFE_INTEGER, ...types);
            if (rows.length) {
                const messages = rows.slice(0, 40).reverse().flatMap(row => {
                    const item = jsonRecord(row.item_json);
                    if (!item || !isPublic(item))
                        return [];
                    if (row.item_type === "agentMessage") {
                        // Desktop also emits a Markdown copy. Show it as history once the card is gone.
                        if (item.delivery === "async" && pending.some(input => input.callId === item.id))
                            return [];
                        return publicMessage("assistant", item.text, item.phase);
                    }
                    if (row.item_type === "userMessage")
                        return codexUserMessage(item);
                    const tool = nativeTool(row.item_type, item, typeof item.id === "string" && item.id ? item.id : `item:${row.rollout_ordinal}`);
                    return tool ? [tool] : [];
                });
                return { messages, before: rows.length > 40 ? rows[39].rollout_ordinal : undefined };
            }
        }
        catch { /* Older projections may lack thread_items. */ }
        finally {
            db?.close();
        }
    }
    if (!belongsToThread(thread.rollout_path, home, thread.id))
        return { messages: [] };
    const page = sessionTail(join(home, "sessions"), thread.rollout_path, 1024 * 1024, before);
    const messages = page.rows.flatMap((row, index) => {
        const item = record(row.payload);
        if (row.type !== "response_item" || !item || !isPublic(item))
            return [];
        if (item.type === "message")
            return item.role === "user" ? codexUserMessage(item) : publicMessage(item.role, item.content, item.phase);
        if (!includeTools)
            return [];
        const tool = rolloutTool(item, typeof item.id === "string" && item.id ? item.id : `rollout:${row.timestamp}:${index}`);
        return tool ? [tool] : [];
    });
    return { before: page.before, messages: includeTools ? mergeActivityTools(messages) : messages };
}
function questionText(value) {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
// An empty entry represents a confirmed prompt whose contents are unavailable.
// Never use the surrounding assistant text or arbitrary tool arguments as a label.
function displayQuestion(value, delivery) {
    const question = record(value);
    if (!question || !isPublic(question) || question.isSecret || question.is_secret)
        return {};
    const prompt = questionText(delivery === "async" ? question.title : question.question);
    if (!prompt)
        return {};
    const options = Array.isArray(question.options) ? question.options.flatMap(value => {
        const option = record(value);
        if (option && (!isPublic(option) || option.isSecret))
            return [];
        const label = questionText(option ? option.label : value);
        return label ? [{ label, description: questionText(option?.description) }] : [];
    }) : [];
    return options.length ? { prompt, options } : { prompt };
}
function tailState(home, thread, now, fallback, turn) {
    if (!existsSync(thread.rollout_path) || !belongsToThread(thread.rollout_path, home, thread.id))
        return fallback;
    try {
        const resolved = new Set();
        const rows = sessionTail(join(home, "sessions"), thread.rollout_path).rows.reverse();
        const start = rows.find(row => row.type === "event_msg" && row.payload?.type === "task_started")?.payload;
        if (turn?.turn_id && start?.turn_id && turn.turn_id !== start.turn_id)
            return fallback;
        for (const row of rows) {
            const item = row.payload;
            if (!item)
                continue;
            if (row.type === "event_msg") {
                if (item.type === "task_complete")
                    return "completed";
                if (item.type === "turn_aborted")
                    return "stopped";
                if (item.type === "task_started")
                    return recentSignal(thread.updated_at * 1000, now);
            }
            if (row.type !== "response_item")
                continue;
            if (item.type === "function_call_output" || item.type === "custom_tool_call_output")
                resolved.add(item.call_id);
            if (item.type === "function_call" && isWait(item.name, item.namespace) && !resolved.has(item.call_id)) {
                if (item.name !== "request_user_input")
                    return "waiting";
                if (!start || !item.call_id || !isPublic(item))
                    return [{}];
                const args = typeof item.arguments === "string" ? jsonRecord(item.arguments) : record(item.arguments);
                return args && isPublic(args) && Array.isArray(args.questions) && args.questions.length
                    ? args.questions.map(value => displayQuestion(value, "blocking")) : [{}];
            }
        }
    }
    catch { /* A rotation can race an index read. */ }
    return fallback;
}
function turnReader(db) {
    try {
        const hasId = db?.prepare("select 1 from pragma_table_info('thread_turns') where name='turn_id'").get();
        return db?.prepare(`select status, started_at, completed_at, rollout_ordinal${hasId ? ",turn_id" : ""} from thread_turns
      where thread_id = ? order by rollout_ordinal desc limit 1`);
    }
    catch {
        return undefined;
    }
}
// An async tool output acknowledges delivery, not the user's decision. Match
// question IDs within the current turn even when the rollout tail has moved on.
function questionReader(db) {
    if (!db)
        return;
    try {
        const hasId = db.prepare("select 1 from pragma_table_info('thread_items') where name='turn_id'").get();
        const scope = "thread_id=? and rollout_ordinal>=?" + (hasId ? " and (? is null or turn_id=?)" : "");
        const questions = db.prepare(`select item_id, item_json from thread_items where ${scope} and item_type='agentMessage'
      and json_extract(item_json,'$.delivery')='async' and json_array_length(item_json,'$.questions')>0 order by rollout_ordinal`);
        const open = "<send_user_message_question_reply>", close = "</send_user_message_question_reply>";
        // Keep answers in SQLite. An ordinary message cannot
        // acknowledge a question, including when it quotes part of the envelope.
        const replies = db.prepare(`with messages as (
        select trim(json_extract(item_json,'$.content[0].text'),char(9,10,13,32)) as body
        from thread_items where ${scope} and item_type='userMessage'
      ), envelopes as (
        select substr(body,${open.length + 1},length(body)-${open.length + close.length}) as payload
        from messages where body glob '${open}*${close}'
      )
      select json_extract(answer.value,'$.questionItemId') as id
      from envelopes, json_each(case when json_valid(payload) then payload end) answer
      where answer.type='object'`).pluck();
        return (thread, turn) => {
            try {
                const params = [thread, turn.rollout_ordinal, ...(hasId ? [turn.turn_id ?? null, turn.turn_id ?? null] : [])];
                const calls = questions.all(...params);
                if (!calls.length)
                    return [];
                const answered = new Set(replies.all(...params));
                const pending = [];
                for (const call of calls) {
                    const item = jsonRecord(call.item_json);
                    if (!item || !Array.isArray(item.questions) || !call.item_id)
                        continue;
                    for (const [index, question] of item.questions.entries()) {
                        if (answered.has(JSON.stringify(["request_user_input_async", call.item_id, index])))
                            continue;
                        pending.push({ callId: call.item_id, question: isPublic(item) ? displayQuestion(question, "async") : {} });
                    }
                }
                return pending;
            }
            catch { /* An incomplete projection is not a request for input. */ }
            return [];
        };
    }
    catch {
        return undefined;
    } // Older projections lack thread_items.
}
function indexedThreads(db, id) {
    const columns = new Set(db.pragma("table_info(threads)").map(row => row.name));
    const optional = ["name", "agent_path", "agent_nickname", "model", "originator", "attached_thread_parent_id"]
        .filter(field => columns.has(field)).map(field => `t.${field},`).join(" ");
    const edges = db.prepare("select 1 from sqlite_master where type='table' and name='thread_spawn_edges'").get();
    return db.prepare(`select t.id, t.source, t.cwd, t.rollout_path, t.updated_at, ${optional}
    ${edges ? "e.parent_thread_id" : "null"} as parent from threads t
    ${edges ? "left join thread_spawn_edges e on e.child_thread_id=t.id" : ""}
    where t.archived=0${id ? " and t.id=?" : ""}`).all(...(id ? [id] : []));
}
function threadParent(thread) {
    let parent = thread.parent ?? thread.attached_thread_parent_id;
    if (!parent && thread.source.startsWith("{")) {
        try {
            parent = JSON.parse(thread.source).subagent?.thread_spawn?.parent_thread_id;
        }
        catch { /* Unknown source. */ }
    }
    return parent;
}
function threadName(thread) {
    return label(thread.name) || label(thread.agent_path && basename(thread.agent_path).replaceAll("_", " "))
        || label(thread.agent_nickname) || defaultAgentName(thread.id);
}
/** Resolve the host-supplied id from the local index, without opening a transcript. */
export function codexInboxThread(id) {
    const home = codexHome();
    let db;
    try {
        const file = newest(home, "state");
        if (!file)
            return;
        db = localDb(join(home, file));
        const thread = indexedThreads(db, id)[0];
        if (!thread)
            return;
        return {
            id, name: threadName(thread), directory: thread.cwd || null, project: basename(thread.cwd || "") || "Codex",
            personal: !threadParent(thread) && ["vscode", "cli"].includes(thread.source) && thread.originator !== "agent-control"
        };
    }
    catch {
        return;
    }
    finally {
        db?.close();
    }
}
export function codexActivity(now, since, registered) {
    const home = codexHome();
    const file = newest(home, "state");
    if (!file)
        throw new Error("Missing Codex index.");
    const historyName = newest(home, "thread_history");
    const history = historyName && join(home, historyName);
    const db = localDb(join(home, file));
    let turns;
    try {
        try {
            if (history)
                turns = localDb(history);
        }
        catch { /* Use the rollout if the index is rotating. */ }
        const lastTurn = turnReader(turns);
        const pendingQuestion = questionReader(turns);
        const rows = indexedThreads(db);
        const threads = new Map(rows.map(row => [row.id, row]));
        const items = new Map();
        function visit(thread) {
            const existing = items.get(thread.id);
            if (existing)
                return existing;
            const parent = threadParent(thread);
            const turn = lastTurn?.get(thread.id);
            const updatedAt = Math.max(thread.updated_at, turn?.completed_at ?? 0, turn?.started_at ?? 0) * 1000;
            let state = turn?.status === "completed" ? "completed" : turn?.status === "failed" ? "failed"
                : turn?.status === "interrupted" ? "stopped" : "unknown";
            const pending = turn?.status === "inProgress" ? pendingQuestion?.(thread.id, turn) ?? [] : [];
            let nativeQuestions = pending.map(input => input.question);
            if (turn?.status === "inProgress" || !turn) {
                const signal = recentSignal(updatedAt, now);
                if (turn || signal === "working" || (!lastTurn && updatedAt >= now - 7 * 86400_000)) {
                    const tail = tailState(home, thread, now, turn ? signal : "unknown", turn);
                    if (Array.isArray(tail)) {
                        nativeQuestions.push(...tail);
                        state = "waiting";
                    }
                    else {
                        if (tail === "completed" || tail === "stopped")
                            nativeQuestions = [];
                        if (!turn || signal === "working")
                            state = tail;
                    }
                }
            }
            const item = {
                id: `codex:${thread.id}`, source: isCliSession(thread) ? "codex-cli" : "codex",
                name: threadName(thread),
                directory: thread.cwd, model: label(thread.model) || undefined, state, updatedAt,
                questionPending: nativeQuestions?.length ? true : undefined, nativeQuestions,
                messages: (before, includeTools) => messages(history, home, thread, nativeQuestions.length ? pending : [], before, includeTools)
            };
            items.set(thread.id, item);
            if (parent) {
                item.parentId = `codex:${parent}`;
                const owner = threads.get(parent);
                if (owner && visit(owner).source === "codex-cli")
                    item.source = "codex-cli";
            }
            return item;
        }
        // A controller poll can touch a months-old attachment today. Resolve its
        // actual turn before applying the time window so polling cannot revive it.
        for (const thread of rows)
            if (thread.updated_at * 1000 >= since || registered.has(thread.id))
                visit(thread);
        let deliveries = [];
        if (turns) {
            try {
                const recent = [...items.entries()].filter(([, item]) => item.updatedAt >= now - DELIVERY_WINDOW_MS || item.state === "working");
                deliveries = codexDeliveries(turns, now, new Set(threads.keys()), recent.map(([id]) => id));
            }
            catch { /* Older projections may lack the delivery metadata. */ }
        }
        return { items: [...items.values()], deliveries };
    }
    finally {
        db.close();
        turns?.close();
    }
}
