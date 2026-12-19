import { createHash } from "node:crypto";
import { ControllerError } from "../core/errors.js";
import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { defaultControlHome } from "../core/paths.js";
const label = z.string().trim().min(1).max(70).regex(/^[^\u0000-\u001f\u007f]+$/u);
const profile = z.object({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/).refine(id => id !== "default" && id !== "environment"),
    label: label.optional(),
    home: z.string().max(4096).refine(isAbsolute),
}).strict();
const configuration = z.object({ version: z.literal(1), desktopLabel: label.optional(), profiles: z.array(z.unknown()).default([]) }).strict();
const MAX_CONFIGURED_CODEX_PROFILES = 16;
export async function readCodexQuotaConfiguration() {
    const path = join(defaultControlHome(), "codex-cli-profiles.json");
    try {
        const file = await stat(path);
        if (!file.isFile() || file.size > 32_000)
            return { profiles: [] };
        const config = configuration.parse(JSON.parse(await readFile(path, "utf8")));
        const profiles = [];
        for (const entry of config.profiles) {
            const parsed = profile.safeParse(entry);
            if (parsed.success)
                profiles.push({ ...parsed.data, configured: true });
        }
        return { desktopLabel: config.desktopLabel, profiles };
    }
    catch {
        return { profiles: [] };
    }
}
export async function codexCliProfiles(configured) {
    const result = [];
    const ids = new Set();
    const homes = new Set();
    const environment = process.env.AGENT_CONTROL_DESKTOP_CLI_HOME ?? process.env.CODEX_HOME ?? "";
    for (const profile of [...configured, { id: "environment", home: environment },
        { id: "default", home: join(homedir(), ".codex") }]) {
        if (!isAbsolute(profile.home) || ("configured" in profile && result.length >= MAX_CONFIGURED_CODEX_PROFILES))
            continue;
        const home = await realpath(profile.home).catch(() => undefined);
        if (!home || !(await stat(home).catch(() => undefined))?.isDirectory())
            continue;
        const canonical = process.platform === "win32" ? home.toLowerCase() : home;
        if (homes.has(canonical) || ids.has(profile.id))
            continue;
        homes.add(canonical);
        ids.add(profile.id);
        result.push({ ...profile, home });
    }
    return result;
}
export function serviceCodexHome() {
    return process.env.CODEX_HOME ?? join(homedir(), ".codex");
}
/** These names are account directories. A Codex --profile is a TOML overlay. */
export async function localCodexAccounts() {
    const { profiles } = await readCodexQuotaConfiguration();
    return codexCliProfiles(profiles);
}
export async function codexAccountChoices() {
    return (await localCodexAccounts()).map(({ id, label }) => ({ id, label: label ??
            (id === "default" ? "Default" : id === "environment" ? "CLI environment" : id) }));
}
export async function selectCodexAccount(id) {
    const account = (await localCodexAccounts()).find(entry => entry.id === id);
    if (!account)
        throw new ControllerError("Unknown or unavailable Codex account. Choose an ID from codex_accounts.", "validation");
    return account;
}
export function codexNamespace(home) {
    const identity = process.platform === "win32" ? home.toLowerCase() : home;
    return createHash("sha256").update(identity).digest("hex").slice(0, 32) + ":";
}
/** Never mutate the service environment or forward another client's identity. */
export function cliEnvironment(home) {
    return {
        CODEX_INTERNAL_ORIGINATOR_OVERRIDE: undefined, CODEX_THREAD_ID: undefined, CODEX_SESSION_ID: undefined,
        ...(home ? {
            CODEX_HOME: home, OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined, OPENAI_ACCESS_TOKEN: undefined,
            CODEX_ACCESS_TOKEN: undefined, CODEX_AUTH_TOKEN: undefined, CODEX_APP_SERVER_URL: undefined,
            CODEX_APP_SERVER: undefined, CODEX_APP_SERVER_AUTH_TOKEN: undefined, CODEX_APP_SERVER_AUTH_TOKEN_FILE: undefined,
            CODEX_REMOTE_TOKEN: undefined, CODEX_REMOTE_TOKEN_FILE: undefined
        } : {})
    };
}
