import { spawnSync } from "node:child_process";
import { accessSync, existsSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, win32 } from "node:path";
import { ControllerError } from "./errors.js";
const desktopCli = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
export const desktopCodexBinary = existsSync(desktopCli) ? desktopCli : "/Applications/ChatGPT.app/Contents/Resources/codex";
function executableFile(file) {
    try {
        accessSync(file, constants.X_OK);
        const resolved = realpathSync(file);
        return statSync(resolved).isFile() ? resolved : undefined;
    }
    catch {
        return undefined;
    }
}
export function findExecutable(command) {
    if (!command)
        return;
    if (process.platform === "win32") {
        // Batch shims require cmd.exe, which would interpret arguments as code.
        const extension = win32.extname(command).toLowerCase();
        if (extension && extension !== ".exe")
            return;
        const filename = extension ? command : command + ".exe";
        if (isAbsolute(filename) || /[/\\]/.test(filename))
            return executableFile(filename);
        for (const entry of (process.env.PATH ?? "").split(win32.delimiter)) {
            const directory = entry.replace(/^"(.*)"$/, "$1");
            if (!isAbsolute(directory))
                continue;
            const executable = executableFile(join(directory, filename));
            if (executable)
                return executable;
        }
        return;
    }
    if (isAbsolute(command) || command.includes("/"))
        return executableFile(command);
    const which = spawnSync("/usr/bin/which", ["--", command], { encoding: "utf8", windowsHide: true });
    return which.status === 0 ? executableFile(which.stdout.trim()) : undefined;
}
/** Find the installed native binary without invoking a launcher shell. */
export function findCodexExecutable(command = process.env.AGENT_CONTROL_CODEX_CLI_BIN, preferDesktop = false) {
    if (command)
        return findExecutable(command);
    if (preferDesktop && process.platform === "darwin") {
        const bundled = executableFile(desktopCodexBinary);
        if (bundled)
            return bundled;
    }
    const onPath = findExecutable("codex");
    if (onPath || process.platform !== "win32")
        return onPath ?? executableFile(join(homedir(), ".local", "bin", "codex"));
    const local = process.env.LOCALAPPDATA;
    const codexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex");
    const standalone = join(codexHome, "packages", "standalone", "current", "bin", "codex.exe");
    return (local && executableFile(join(local, "Programs", "OpenAI", "Codex", "bin", "codex.exe"))) || executableFile(standalone);
}
export function requireCodexExecutable(command) {
    const executable = findCodexExecutable(command);
    if (executable)
        return executable;
    throw new ControllerError("Codex executable is unavailable. Set AGENT_CONTROL_CODEX_CLI_BIN to the installed native executable.", "backend_unavailable");
}
