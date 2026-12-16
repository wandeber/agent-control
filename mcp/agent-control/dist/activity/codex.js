import { createHash } from "node:crypto";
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
        if (Array.isArray(kinds) && typeof kinds[index] === "string" && kinds[index] !== "unknown") {
            return kinds[index] === "user.text" || (kinds[index] === "user.answered_question" && questionReply(part.text).length > 0);
        }
        return !INTERNAL_USER_TEXT.test(part.text);
    }) : typeof item.content === "string" && !INTERNAL_USER_TEXT.test(item.content) ? item.content : [];
    const visible = publicMessage("user", content);
    const reply = visible.length ? questionReply(visible[0].text) : [];
    if (reply.length)
        return publicMessage("user", reply.map(entry => entry.answer).join("\n"));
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
const REPLY_OPEN = "<send_user_message_question_reply>";
const REPLY_CLOSE = "</send_user_message_question_reply>";
function questionReply(text) {
    const body = text.trim();
    if (!body.startsWith(REPLY_OPEN) || !body.endsWith(REPLY_CLOSE))
        return [];
    try {
        const parsed = JSON.parse(body.slice(REPLY_OPEN.length, -REPLY_CLOSE.length));
        const entries = Array.isArray(parsed) ? parsed : [parsed];
        return entries.every(entry => typeof entry?.questionItemId === "string" && typeof entry.answer === "string") ? entries : [];
    }
    catch {
        return [];
    }
}
function questionInput(threadId, callId, index, kind, value, turnId) {
    // A signal-only entry carries no recordable identity. Do not recover private
    // content from a tool envelope or synthesize an ID from the display position.
    const source = record(value);
    const prompt = source && isPublic(source) && !source.isSecret && !source.is_secret
        ? questionText(kind === "async" ? source.title : source.question) : undefined;
    if (!prompt)
        return { callId, question: {} };
    const options = Array.isArray(source?.options) ? source.options.flatMap((value, index) => {
        const option = record(value);
        if (option && (!isPublic(option) || option.isSecret || option.is_secret))
            return [];
        const label = questionText(option ? option.label : value);
        return label ? [{ id: String(index + 1), label, description: questionText(option?.description) }] : [];
    }) : [];
    const question = options.length ? { prompt, options } : { prompt };
    if (!turnId || !callId)
        return { callId, question };
    const questionKey = kind === "blocking" && typeof source?.id === "string" && source.id ? source.id : undefined;
    const ref = { turnId, callId, index, kind, questionKey };
    const digest = createHash("sha256").update(JSON.stringify([threadId, ref, question])).digest("hex");
    return { callId, question: { ...question, nativeId: `native_${digest}` }, ref };
}
function blockingInputs(threadId, item, turnId) {
    const callId = typeof item.call_id === "string" ? item.call_id : "";
    const args = typeof item.arguments === "string" ? jsonRecord(item.arguments) : record(item.arguments);
    return callId && isPublic(item) && args && isPublic(args) && Array.isArray(args.questions) && args.questions.length
        ? args.questions.map((value, index) => questionInput(threadId, callId, index, "blocking", value, turnId))
        : [{ callId, question: {} }];
}
function threadRollout(home, thread, bytes) {
    if (!existsSync(thread.rollout_path) || !belongsToThread(thread.rollout_path, home, thread.id))
        return [];
    return sessionTail(join(home, "sessions"), thread.rollout_path, bytes).rows;
}
function tailState(home, thread, now, fallback, turn) {
    try {
        const resolved = new Set();
        const rows = threadRollout(home, thread).reverse();
        const boundary = rows.findIndex(row => row.type === "event_msg" && row.payload?.type === "task_started");
        const start = rows[boundary]?.payload;
        const turnId = typeof start?.turn_id === "string" ? start.turn_id : undefined;
        if (turn?.turn_id && turnId && turn.turn_id !== turnId)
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
                if (!start)
                    return [{ callId: "", question: {} }];
                const calls = rows.slice(0, boundary).filter(row => row.type === "response_item" &&
                    row.payload?.type === "function_call" && row.payload.call_id === item.call_id);
                return blockingInputs(thread.id, item, calls.length === 1 ? turnId : undefined);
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
function asyncQuestionProjection(db, exact) {
    const hasId = db.prepare("select 1 from pragma_table_info('thread_items') where name='turn_id'").get();
    const scope = "thread_id=?" + (exact ? " and turn_id=?" : " and rollout_ordinal>=?" + (hasId ? " and (? is null or turn_id=?)" : ""));
    const base = `from thread_items where ${scope}`;
    return {
        hasId: Boolean(hasId),
        questions: db.prepare(`select item_id, item_json, rollout_ordinal, ${hasId ? "turn_id" : "null as turn_id"},
      count(*) over (partition by item_id${hasId ? ",turn_id" : ""}) as copies ${base} and item_type='agentMessage'
      and json_extract(item_json,'$.delivery')='async' and json_array_length(item_json,'$.questions')>0 order by rollout_ordinal`),
        replies: db.prepare(`select item_id,item_json,rollout_ordinal from thread_items where ${scope} and item_type='userMessage'
      and trim(json_extract(item_json,'$.content[0].text'),char(9,10,13,32)) glob '${REPLY_OPEN}*${REPLY_CLOSE}' order by rollout_ordinal`)
    };
}
function projectedReplies(rows) {
    return rows.flatMap(row => {
        const item = jsonRecord(row.item_json);
        const part = record(Array.isArray(item?.content) && item.content.length === 1 ? item.content[0] : undefined);
        if (!item || !isPublic(item) || !part || !isPublic(part) || !["text", "input_text"].includes(String(part.type)) || typeof part.text !== "string")
            return [];
        return questionReply(part.text).map(reply => ({ ...reply, ordinal: row.rollout_ordinal }));
    });
}
function desktopQuestionId(callId, index) {
    return JSON.stringify(["request_user_input_async", callId, index]);
}
function questionReader(db) {
    if (!db)
        return;
    try {
        const { hasId, questions, replies } = asyncQuestionProjection(db, false);
        return (thread, turn) => {
            try {
                const params = [thread, turn.rollout_ordinal, ...(hasId ? [turn.turn_id ?? null, turn.turn_id ?? null] : [])];
                const calls = questions.all(...params);
                if (!calls.length)
                    return [];
                const answered = new Map(projectedReplies(replies.all(...params))
                    .map(reply => [reply.questionItemId, reply.ordinal]));
                const pending = [];
                for (const call of calls) {
                    const item = jsonRecord(call.item_json);
                    if (!item || !Array.isArray(item.questions) || !call.item_id)
                        continue;
                    for (const [index, question] of item.questions.entries()) {
                        if ((answered.get(desktopQuestionId(call.item_id, index)) ?? -1) > call.rollout_ordinal)
                            continue;
                        const turnId = call.copies === 1 && call.turn_id === turn.turn_id ? turn.turn_id : undefined;
                        pending.push(questionInput(thread, call.item_id, index, "async", isPublic(item) ? question : undefined, turnId));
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
function threadQuestionState(home, thread, now, lastTurn, pendingQuestion) {
    const turn = lastTurn?.get(thread.id);
    const updatedAt = Math.max(thread.updated_at, turn?.completed_at ?? 0, turn?.started_at ?? 0) * 1000;
    let state = turn?.status === "completed" ? "completed" : turn?.status === "failed" ? "failed"
        : turn?.status === "interrupted" ? "stopped" : "unknown";
    const pending = turn?.status === "inProgress" ? pendingQuestion?.(thread.id, turn) ?? [] : [];
    let inputs = pending;
    if (turn?.status === "inProgress" || !turn) {
        const signal = recentSignal(updatedAt, now);
        if (turn || signal === "working" || (!lastTurn && updatedAt >= now - 7 * 86400_000)) {
            const tail = tailState(home, thread, now, turn ? signal : "unknown", turn);
            if (Array.isArray(tail)) {
                inputs = [...pending, ...tail];
                state = "waiting";
            }
            else {
                if (tail === "completed" || tail === "stopped")
                    inputs = [];
                if (!turn || signal === "working")
                    state = tail;
            }
        }
    }
    return { inputs, state, updatedAt, pending };
}
function findCodexThread(home, threadId) {
    const file = newest(home, "state");
    if (!file)
        return;
    const db = localDb(join(home, file));
    try {
        return indexedThreads(db, threadId)[0];
    }
    finally {
        db.close();
    }
}
function openThreadHistory(home) {
    const file = newest(home, "thread_history");
    if (file)
        return localDb(join(home, file));
}
export function codexPendingQuestion(threadId, nativeId) {
    const home = codexHome();
    let db;
    try {
        const thread = findCodexThread(home, threadId);
        if (!thread)
            return;
        try {
            db = openThreadHistory(home);
        }
        catch { /* Use the rollout if the index is rotating. */ }
        const { inputs } = threadQuestionState(home, thread, Date.now(), turnReader(db), questionReader(db));
        const input = inputs.find(value => value.question.nativeId === nativeId);
        if (input?.ref)
            return { question: input.question, ref: input.ref };
    }
    catch { /* Do not record from a stale or unreadable source. */ }
    finally {
        db?.close();
    }
}
function answerMatchesOption(question, answer, optionId) {
    if (!optionId)
        return true;
    const matching = question.options?.filter(option => option.label === answer);
    return matching?.length === 1 && matching[0].id === optionId;
}
function hasProjectedReply(db, threadId, ref, nativeId, answer, optionId) {
    const { questions, replies } = asyncQuestionProjection(db, true);
    const calls = questions.all(threadId, ref.turnId).filter(call => call.item_id === ref.callId);
    if (calls.length !== 1)
        return false;
    const call = calls[0];
    const item = jsonRecord(call.item_json);
    if (!item || !isPublic(item) || !Array.isArray(item.questions))
        return false;
    const { question } = questionInput(threadId, ref.callId, ref.index, "async", item.questions[ref.index], ref.turnId);
    if (question.nativeId !== nativeId || !question.prompt || !answerMatchesOption(question, answer, optionId))
        return false;
    const rawPrompt = record(item.questions[ref.index])?.title;
    if (typeof rawPrompt !== "string")
        return false;
    // Codex replaces line breaks and truncates prompt text at a UTF-8 boundary
    // when producing an explicit form reply. Never accept a plain user message.
    const bytes = Buffer.from(rawPrompt);
    let end = Math.min(bytes.length, 512);
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80)
        end--;
    const prefix = bytes.subarray(0, end).toString().replace(/[\r\n]/g, " ");
    const exact = projectedReplies(replies.all(threadId, ref.turnId)).filter(reply => reply.ordinal > call.rollout_ordinal && reply.questionItemId === desktopQuestionId(ref.callId, ref.index)
        && (reply.question === rawPrompt || reply.question === prefix));
    return exact.length > 0 && exact.every(reply => reply.answer === answer);
}
function hasBlockingReply(home, thread, ref, nativeId, answer, optionId) {
    if (!ref.questionKey)
        return false;
    let inTurn = false;
    let matched = false;
    // Read only a bounded slice of the owned rollout. No other turn can verify
    // a reply even if the native caller reused the same call and question IDs.
    for (const { type, payload: item } of threadRollout(home, thread, 1024 * 1024)) {
        if (!item)
            continue;
        if (type === "event_msg") {
            if (item.type === "task_started") {
                inTurn = item.turn_id === ref.turnId;
                matched = false;
            }
            else if (item.type === "task_complete" || item.type === "turn_aborted") {
                inTurn = false;
            }
        }
        if (!inTurn || type !== "response_item" || item.call_id !== ref.callId)
            continue;
        if (item.type === "function_call" && item.name === "request_user_input") {
            const input = blockingInputs(thread.id, item, ref.turnId)[ref.index];
            if (matched || input?.question.nativeId !== nativeId || !answerMatchesOption(input.question, answer, optionId))
                return false;
            const args = typeof item.arguments === "string" ? jsonRecord(item.arguments) : record(item.arguments);
            const questions = Array.isArray(args?.questions) ? args.questions : [];
            matched = questions.filter(value => record(value)?.id === ref.questionKey).length === 1;
        }
        if (item.type === "function_call_output" && matched && isPublic(item)) {
            const output = typeof item.output === "string" ? jsonRecord(item.output) : record(item.output);
            const answers = record(record(output?.answers)?.[ref.questionKey])?.answers;
            return Array.isArray(answers) && answers.length === 1
                && (answers[0] === answer || (!optionId && answers[0] === `user_note: ${answer}`));
        }
    }
    return false;
}
export function codexHasNativeReply(threadId, ref, nativeId, answer, optionId) {
    const home = codexHome();
    let db;
    try {
        if (ref.kind === "blocking") {
            const thread = findCodexThread(home, threadId);
            return Boolean(thread && hasBlockingReply(home, thread, ref, nativeId, answer, optionId));
        }
        db = openThreadHistory(home);
        return Boolean(db && hasProjectedReply(db, threadId, ref, nativeId, answer, optionId));
    }
    catch {
        return false;
    }
    finally {
        db?.close();
    }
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
            const { inputs, state, updatedAt, pending } = threadQuestionState(home, thread, now, lastTurn, pendingQuestion);
            const nativeQuestions = inputs.map(input => input.question);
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
