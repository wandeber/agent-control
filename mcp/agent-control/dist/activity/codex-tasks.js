import { statSync } from "node:fs";
import { join } from "node:path";
import { belongsToThread } from "../adapters/codex-session.js";
import { taskList } from "./harness-tasks.js";
import { isPublic, jsonRecord, record, sessionTail } from "./local.js";
const cached = new Map();
const windowBytes = 512 * 1024;
function readTasks(root, file) {
    const acknowledgements = new Set();
    let before;
    // Codex persists the function call and successful result. Its live
    // turn/plan/updated notification is not replayed for an unloaded thread.
    for (let page = 0; page < 8; page++) {
        const tail = sessionTail(root, file, windowBytes, before);
        for (const row of tail.rows.reverse()) {
            const item = record(row.payload);
            if (!item || !isPublic(item))
                continue;
            if (row.type === "event_msg") {
                if (item.type === "thread_rolled_back")
                    return;
                if (item.type === "plan_update") {
                    const tasks = taskList(item.plan, "step");
                    if (tasks)
                        return tasks;
                }
            }
            if (row.type !== "response_item" || typeof item.call_id !== "string")
                continue;
            if (item.type === "function_call_output") {
                if (item.output === "Plan updated")
                    acknowledgements.add(item.call_id);
            }
            else if (item.type === "function_call" && acknowledgements.delete(item.call_id) && item.name === "update_plan" && !item.namespace) {
                const args = typeof item.arguments === "string" ? jsonRecord(item.arguments) : record(item.arguments);
                if (args && isPublic(args)) {
                    const tasks = taskList(args.plan, "step");
                    if (tasks)
                        return tasks;
                }
            }
        }
        if (!tail.before || tail.before === before)
            break;
        before = tail.before;
    }
}
export function codexTasks(home, file, thread) {
    try {
        const stat = statSync(file);
        const key = JSON.stringify([home, thread]);
        const signature = JSON.stringify([file, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
        const previous = cached.get(key);
        if (previous?.signature === signature)
            return previous.tasks;
        if (!belongsToThread(file, home, thread))
            return;
        const tasks = readTasks(join(home, "sessions"), file);
        if (cached.size >= 128 && !previous)
            cached.delete(cached.keys().next().value);
        cached.set(key, { signature, tasks });
        return tasks;
    }
    catch { /* Missing rollout, unsupported format, or concurrent rotation. */ }
}
