import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ControllerError } from "./errors.js";
export function containsPath(parent, child) {
    const path = relative(parent, child);
    return path === "" || (path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path));
}
/** Include scripts, references, assets and link identities, not only SKILL.md. */
export function skillTreeHash(skillPath) {
    const root = realpathSync(dirname(skillPath));
    const hash = createHash("sha256");
    const walk = (directory) => {
        for (const name of readdirSync(directory).sort()) {
            const path = join(directory, name), stat = lstatSync(path);
            hash.update(relative(root, path) + "\0");
            if (stat.isSymbolicLink()) {
                const target = realpathSync(path);
                if (!containsPath(root, target))
                    throw new ControllerError("A selected skill links outside its portable resource directory.", "capability_unavailable", { capability_kind: "skill", capability_id: skillPath, path });
                hash.update("link\0" + readlinkSync(path) + "\0");
                // Its target is visited independently in this same tree. Do not follow
                // links recursively: cycles cannot bypass the bounded tree identity.
            }
            else if (stat.isDirectory()) {
                hash.update("directory\0");
                walk(path);
            }
            else if (stat.isFile())
                hash.update("file\0").update(readFileSync(path));
            else
                throw new ControllerError("A selected skill contains a non-portable resource.", "capability_unavailable", { capability_kind: "skill", capability_id: skillPath, path });
            hash.update("\0");
        }
    };
    walk(root);
    return hash.digest("hex");
}
/** Snapshot the user document and ordered ancestor project instructions. */
export function portableProjectInstructions(cwd) {
    const directories = [];
    let current = resolve(cwd);
    for (;;) {
        directories.unshift(current);
        const parent = dirname(current);
        if (parent === current)
            break;
        current = parent;
    }
    directories.unshift(process.env.CODEX_HOME ?? join(homedir(), ".codex"));
    const result = [], seen = new Set();
    for (const directory of directories) {
        const path = ["AGENTS.override.md", "AGENTS.md"].map(name => join(directory, name)).find(path => existsSync(path));
        if (!path || seen.has(realpathSync(path)))
            continue;
        seen.add(realpathSync(path));
        result.push({ path: realpathSync(path), content: readFileSync(path, "utf8") });
    }
    return result;
}
export function projectInstructionsText(files) {
    return files.map(file => `<agent-control-project-instructions path=${JSON.stringify(file.path)}>\n${file.content}\n</agent-control-project-instructions>`).join("\n\n");
}
/** Object-map iteration order is not a change to a capability contract. */
export function canonicalJson(value) {
    const canonical = (entry) => Array.isArray(entry) ? entry.map(canonical)
        : entry && typeof entry === "object" ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, canonical(value)])) : entry;
    return JSON.stringify(canonical(value));
}
