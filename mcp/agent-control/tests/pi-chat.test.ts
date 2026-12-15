import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PiChat } from "../src/activity/pi-chat.js";
import { piActivity } from "../src/activity/pi.js";

let home: string, cwd: string, path: string, chat: PiChat;
const initial = () => [
  { type: "session", version: 3, id: "session-1", cwd },
  { type: "model_change", id: "m", parentId: null, provider: "example", modelId: "previous" },
  { type: "thinking_level_change", id: "t", parentId: "m", thinkingLevel: "low" },
  { type: "message", id: "a", parentId: "t", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Previous turn" }] } }
];
const writeRows = (rows: object[]) => writeFileSync(path, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
const observation = () => piActivity(Date.now(), 0)[0]!;
const selection = { text: "Continue here", provider: "example", model: "selected", effort: "high" };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pi-chat-test-"));
  cwd = join(home, "workspace");
  mkdirSync(cwd);
  mkdirSync(join(home, "sessions"));
  path = join(home, "sessions", "session.jsonl");
  vi.stubEnv("AGENT_CONTROL_HOME", join(home, "control"));
  vi.stubEnv("PI_CODING_AGENT_DIR", join(home, "pi-config"));
  vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", join(home, "sessions"));
  writeRows(initial());
  chat = new PiChat();
});
afterEach(async () => {
  chat.close();
  const runtime = join(home, "control", "browser-pi-chat");
  if (existsSync(runtime)) await vi.waitFor(() => expect(readdirSync(runtime).some(name => name.startsWith("turn-"))).toBe(false));
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function fakePi(sessionId: string) {
  const executable = join(home, "pi");
  vi.stubEnv("AGENT_CONTROL_PI_BIN", executable);
  writeFileSync(executable, `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const args = process.argv.slice(2);
if (args.includes('--hold')) {
  process.stdout.write('ready\\n');
  setInterval(() => {}, 60000);
  return;
}
const get = key => args[args.indexOf(key) + 1];
const path = get('--session');
const [provider, id] = get('--model').split('/');
const emit = row => process.stdout.write(JSON.stringify(row) + '\\n');
const append = row => fs.appendFileSync(path, JSON.stringify(row) + '\\n');
if (!['--no-tools', '--no-mcp', '--no-extensions', '--no-approve', '--no-context-files'].every(flag => args.includes(flag))) process.exit(1);
try { fs.writeFileSync('workspace-must-stay-read-only', ''); process.exit(2); } catch {}
readline.createInterface({ input: process.stdin }).on('line', line => {
  const command = JSON.parse(line);
  const respond = data => emit({ type: 'response', id: command.id, success: true, data });
  if (command.type === 'get_state') respond({model: {provider, id}, sessionId: ${JSON.stringify(sessionId)}, sessionFile: path, isStreaming: false, isCompacting: false, pendingMessageCount: 0, thinkingLevel: get('--thinking')});
  if (command.type === 'get_available_models') respond({models: [{provider, id}]});
  if (command.type === 'prompt') {
    append({type: 'message', id: 'u', parentId: 'a', message: {role: 'user', content: [{type: 'text', text: command.message}]}});
    respond({disposition: 'started'});
    setTimeout(() => {
      append({type: 'message', id: 'r', parentId: 'u', message: {role: 'assistant', stopReason: 'stop', content: [{type: 'text', text: provider + '/' + id + ':' + get('--thinking')}]}});
      emit({type: 'agent_settled'});
    }, 350);
  }
});`, { mode: 0o700 });
}

it("requires a terminal turn on the branch that Pi will resume", async () => {
  writeRows([...initial(), { type: "message", id: "u", parentId: "t", message: { role: "user" } },
    { type: "label", id: "leaf", parentId: "u" }]);
  expect(await chat.inspect(observation())).toMatchObject({ reason: expect.stringMatching(/no verifiable finished turn/) });
});

it.runIf(process.platform === "darwin")("sends with the selected model and thinking level to the existing session", async () => {
  fakePi("session-1");
  const item = observation();
  expect(await chat.inspect(item)).toEqual({ provider: "example", model: "previous", effort: "low" });
  await chat.send(item, selection);
  await expect(chat.send(item, selection)).rejects.toThrow("already has a reply in progress");
  await vi.waitFor(() => expect(item.messages?.().messages.slice(-2)).toEqual([
    { role: "user", text: selection.text }, { role: "assistant", text: "example/selected:high" }
  ]));
  expect(readdirSync(join(home, "sessions"))).toEqual(["session.jsonl"]);
  expect(existsSync(join(cwd, "workspace-must-stay-read-only"))).toBe(false);
});

it.runIf(process.platform === "darwin")("leaves the session alone if Pi opened a different identity", async () => {
  fakePi("wrong-session");
  const before = readFileSync(path, "utf8");
  await expect(chat.send(observation(), selection)).rejects.toThrow("did not reopen the exact idle session");
  expect(readFileSync(path, "utf8")).toBe(before);
  expect(readdirSync(join(home, "sessions"))).toEqual(["session.jsonl"]);
});


it.runIf(process.platform === "darwin")("requires the interactive Pi process to exit before sending", async () => {
  fakePi("session-1");
  const child = spawn(join(home, "pi"), ["--hold"], { stdio: ["ignore", "pipe", "ignore"] });
  const exited = once(child, "close");
  try {
    await once(child.stdout, "data");
    const item = observation();
    expect(await chat.inspect(item)).toMatchObject({ reason: expect.stringMatching(/local Pi process is open/) });
    await expect(chat.send(item, selection)).rejects.toThrow("local Pi process is open");
  } finally { child.kill(); await exited; }
});
