// Exercise the installed application, including the native webview's acknowledgements.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const windows = process.platform === "win32";
// Tauri rejects a macOS executable path containing a symlink, including /tmp.
const root = await realpath(process.argv[2]);
const bin = windows ? root : join(root, "Contents/MacOS");
const resources = windows ? root : join(root, "Contents/Resources");
const helper = join(resources, "control/skills/agent-office/scripts/office.mjs");
const home = await mkdtemp(join(tmpdir(), "Agent Control test "));
const servers = [createServer(), createServer()];
const [web, api] = await Promise.all(servers.map(async server => {
  server.listen(0, "localhost");
  await once(server, "listening");
  return server.address().port;
}));
await Promise.all(servers.map(server => new Promise(done => server.close(done))));

// Keep test state, indexes and MCP registration separate from any developer session.
const inherited = ["PATH", "SystemRoot", "SystemDrive", "ComSpec", "ProgramFiles", "ProgramFiles(x86)",
  "PROCESSOR_ARCHITECTURE", "TEMP", "TMP", "TMPDIR", "LANG", "USER", "USERNAME", "LOGNAME"];
const env = {
  ...Object.fromEntries(inherited.filter(key => process.env[key]).map(key => [key, process.env[key]])),
  AGENT_CONTROL_DESKTOP_PORT: String(web), AGENT_CONTROL_DESKTOP_API_PORT: String(api),
  APPDATA: join(home, "Roaming"),
  HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "Local"), XDG_DATA_HOME: join(home, "data"),
  AGENT_CONTROL_HOME: home, AGENT_CONTROL_DB: join(home, "state.sqlite"), CODEX_HOME: join(home, ".codex"),
  AGENT_CONTROL_CODEX_CLI_BIN: join(home, "no-codex"), AGENT_CONTROL_PI_BIN: join(home, "no-pi"),
  PI_CODING_AGENT_SESSION_DIR: join(home, "pi"), AGENT_CONTROL_OPENCODE_DB: join(home, "opencode.db"),
  AGENT_CONTROL_OPENCHAMBER_PORT: "0", CODEX_THREAD_ID: randomUUID()
};
// A test instance must not restore windows from a previous macOS app session.
const args = windows ? [] : ["-ApplePersistenceIgnoreState", "YES"];
const app = spawn(join(bin, windows ? "agent-control-desktop.exe" : "agent-control-desktop"), args, {
  env, cwd: home, stdio: "inherit"
});
const exited = once(app, "exit");
const origin = "http://localhost:" + web;
const control = "http://localhost:" + api + "/api/control";
const execute = promisify(execFile);
async function office(...args) {
  const { stdout } = await execute(join(bin, windows ? "node.exe" : "node"), [helper, ...args, "--console", "desktop"],
    { env, cwd: home, timeout: 35_000, windowsHide: true });
  return JSON.parse(stdout);
}
async function waitForReady(check, timeout = 60_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    assert.equal(app.exitCode ?? app.signalCode, null, "Desktop exited before the smoke test completed.");
    if (await check()) return;
    await delay(500);
  }
  throw new Error("The packaged desktop app did not become ready.");
}

try {
  await waitForReady(async () => {
    const response = await fetch(control + "/office", { headers: { origin }, signal: AbortSignal.timeout(2000) }).catch(() => null);
    return response?.ok;
  });
  assert.equal((await fetch(control + "/office", { headers: { origin: "http://localhost:1" } })).status, 403);
  const dictation = await (await fetch(control + "/chat/transcribe", { headers: { origin } })).json();
  assert.equal(dictation.localModel, windows ? "whisper-base" : process.arch === "arm64" ? "qwen3-asr" : null);
  await waitForReady(async () => {
    const result = await office("navigate", "building", "--company", "General");
    if (result.status === "no_console") return false;
    assert.equal(result.status, "applied");
    return true;
  });
  assert.equal((await office("navigate", "company_chat", "--company", "General")).status, "applied");
  assert.equal((await office("reload")).status, "applied");
  console.log("The installed app acknowledged Building, Conversations and reload.");
} finally {
  app.kill();
  await exited;
  // Closing the native window process releases the service's stdin.
  await rm(home, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
}
