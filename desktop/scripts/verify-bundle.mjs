import { execFileSync } from "node:child_process";
import { createReadStream, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";

const profile = process.argv[2];
if (!["debug", "release"].includes(profile)) throw new Error("Missing desktop build profile.");
const root = resolve(import.meta.dirname, "../src-tauri");
const target = resolve(process.env.CARGO_TARGET_DIR || join(root, "target"));
const windows = process.platform === "win32";
const output = join(target, profile);
const app = join(output, "bundle/macos/Agent Control.app");
const node = windows ? join(output, "node.exe") : join(app, "Contents/MacOS/node");
const service = join(windows ? output : join(app, "Contents/Resources"), "control/mcp/agent-control");
const run = (binary, args) => execFileSync(binary, args, { stdio: "inherit", cwd: service });
async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
if (await digest(node) !== await digest(process.execPath)) throw new Error("Bundled Node differs from the build runtime.");
if (windows) {
  const installers = readdirSync(join(output, "bundle/nsis")).filter(file => file.endsWith("-setup.exe"));
  if (installers.length !== 1) throw new Error("Expected one NSIS installer.");
} else {
  // Keep Node's own signature for V8 and SQLite. Only sign the enclosing local app.
  run("/usr/bin/codesign", ["--force", "--sign", "-", "--options", "runtime",
    "--entitlements", join(root, "Entitlements.plist"), app]);
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
}
run(node, ["-e", 'new (require("better-sqlite3"))(":memory:").prepare("SELECT 1").get()']);
