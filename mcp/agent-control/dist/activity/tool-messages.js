import { toolActivity } from "../core/tool-activity.js";
import { isPublic, record } from "./local.js";
const REDACTED = "[REDACTED]";
const MAX_PREVIEW = 4096;
const SENSITIVE_KEY = /authorization|cookie|credential|password|passphrase|secret|token|apikey|privatekey|accesskey|clientkey|^env$|^environment$|^headers$/i;
const PRIVATE_KEY = /^(?:reasoning|thinking|encrypted|internal|systemprompt|developerprompt)|^_meta$|^metadata$/i;
const PRIVATE_PART = /^(?:reasoning|thinking|redacted_thinking|encrypted_content|image|image[_-]?url|input[_-]?image|output[_-]?image|resource|resource_link)$/i;
function clip(text, limit) {
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
function redact(text, secrets) {
    let result = text;
    for (const secret of secrets)
        result = result.split(secret).join(REDACTED);
    return result.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, REDACTED)
        .replace(/(\b(?:set-cookie|cookie|authorization)\s*:\s*)[^\r\n]+/gi, `$1${REDACTED}`)
        .replace(/data:[\w/+.=-]+;base64,[A-Za-z0-9+/=]+/gi, REDACTED)
        .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+\/-]+=*/gi, REDACTED)
        .replace(/((?:authorization|cookie|password|secret|token|api[_-]?key)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s,;}]+)/gi, `$1${REDACTED}`)
        .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, `$1${REDACTED}@`)
        .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_\w{20,}|github_pat_[\w_]{20,}|xox[baprs]-[\w-]{12,}|AKIA[A-Z0-9]{16})\b/g, REDACTED);
}
function preview(value, secrets) {
    if (typeof value === "string" && /^[\s]*[\[{]/.test(value)) {
        try {
            value = JSON.parse(value);
        }
        catch { /* Shell output and custom inputs can be plain text. */ }
    }
    let budget = MAX_PREVIEW;
    function visit(item, depth) {
        if (depth > 4 || budget <= 0)
            return "…";
        budget -= 1;
        if (typeof item === "string") {
            const output = clip(redact(item, secrets), Math.max(1, budget));
            budget -= output.length;
            return output;
        }
        if (item === null || typeof item === "boolean" || typeof item === "number")
            return item;
        if (Array.isArray(item))
            return item.slice(0, 20).map(child => visit(child, depth + 1)).filter(child => child !== undefined);
        const object = record(item);
        if (!object || !isPublic(object) || PRIVATE_PART.test(String(object.type)))
            return undefined;
        const fields = [];
        for (const [key, child] of Object.entries(object).slice(0, 20)) {
            const normalized = key.replace(/[-_\s]/g, "");
            if (PRIVATE_KEY.test(key) || PRIVATE_KEY.test(normalized))
                continue;
            const label = clip(redact(key, secrets), 80);
            budget -= label.length;
            const detail = SENSITIVE_KEY.test(normalized) ? REDACTED : visit(child, depth + 1);
            if (detail !== undefined)
                fields.push([label, detail]);
            if (budget <= 0)
                break;
        }
        return Object.fromEntries(fields);
    }
    const result = visit(value, 0);
    if (result === undefined || typeof result === "string")
        return result;
    const serialized = JSON.stringify(result);
    return serialized.length > MAX_PREVIEW ? clip(serialized, MAX_PREVIEW) : result;
}
export function activityTool(item, id, eventType) {
    const tool = toolActivity(item, id, eventType);
    const secrets = Object.entries(process.env).flatMap(([key, value]) => value && value.length >= 6
        && SENSITIVE_KEY.test(key.replaceAll("_", "")) ? [value] : []);
    const name = clip(redact(tool.name, secrets), 120) || "Tool";
    return { role: "tool", text: name, metadata: { tool_activity: {
                call_id: clip(redact(tool.call_id, secrets), 256), name, status: tool.status,
                command: typeof tool.command === "string" ? clip(redact(tool.command, secrets), MAX_PREVIEW) : undefined,
                input: preview(tool.input, secrets), output: preview(tool.output, secrets), error: preview(tool.error, secrets),
                exit_code: tool.exit_code
            } } };
}
/** A result updates its call where it first appeared in the transcript. */
export function mergeActivityTools(messages) {
    const calls = new Map();
    const result = [];
    for (const message of messages) {
        const tool = record(message.metadata?.tool_activity);
        const id = tool?.call_id;
        if (!tool || typeof id !== "string") {
            result.push(message);
            continue;
        }
        const index = calls.get(id);
        if (index === undefined) {
            calls.set(id, result.length);
            result.push(message);
            continue;
        }
        const previous = result[index];
        const before = record(previous.metadata?.tool_activity);
        const details = Object.fromEntries(Object.entries(tool).filter(([, value]) => value !== undefined));
        const name = message.text === "Tool result" ? previous.text : message.text;
        result[index] = { ...previous, text: name, metadata: { tool_activity: { ...before, ...details, name } } };
    }
    return result;
}
