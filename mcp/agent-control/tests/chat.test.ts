import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startControlServer } from "../src/control-server.js";

const origin = "http://localhost:3766";
let home: string, url: string, app: Awaited<ReturnType<typeof startControlServer>>;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "chat-"));
  vi.stubEnv("AGENT_CONTROL_HOME", home);
  vi.stubEnv("AGENT_CONTROL_DB", join(home, "state.sqlite"));
  vi.stubEnv("CODEX_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", home);
  vi.stubEnv("AGENT_CONTROL_OPENCODE_DB", join(home, "opencode.db"));
  vi.stubEnv("AGENT_CONTROL_OPENCHAMBER_PORT", "0");
  const executable = join(home, "codex");
  vi.stubEnv("AGENT_CONTROL_CODEX_CLI_BIN", executable);
  writeFileSync(executable, `#!/usr/bin/env node
const print = row => console.log(JSON.stringify(row));
if (process.argv[2] === "app-server") {
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const { id, method } = JSON.parse(line);
    if (id == null) return;
    const result = method === "config/read" ? { config: { model: "one", model_provider: "openai" } }
      : method === "model/list" ? { data: ["one", "two"].map(model => ({
        model, displayName: "Model " + model, supportedReasoningEfforts: [{reasoningEffort: "high"}]
      })) } : {};
    print({ id, result });
  });
} else {
  const args = process.argv.slice(2);
  const model = args[args.indexOf("--model") + 1];
  const session = "11111111-1111-1111-1111-111111111111";
  const resumed = args.includes("resume") && args[args.indexOf("resume") + 1] === session;
  const message = require("node:fs").readFileSync(0, "utf8").trim();
  print({type: "thread.started", thread_id: session});
  print({type: "item.completed", item: {type: "agent_message", id: "result", text: JSON.stringify({ model, resumed, message }) }});
  print({type: "turn.completed"});
}`, { mode: 0o700 });
  app = await startControlServer({ host: "localhost", port: 0, uiOrigin: origin });
  url = `http://localhost:${(app.server.address() as AddressInfo).port}/api/control`;
});

afterEach(async () => {
  await app.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const post = (body: object) => fetch(url + "/chat/send", {
  method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body)
});

it("limits local conversation and dictation requests to the configured browser console", async () => {
  for (const route of ["projects", "options", "send", "transcribe"]) {
    const response = await fetch(url + "/chat/" + route, {
      method: route === "send" || route === "transcribe" ? "POST" : "GET",
      headers: { origin: "http://localhost:9999" }
    });
    expect(response.status).toBe(403);
  }
});

it("rejects a fabricated model before starting a session", async () => {
  const response = await post({ target: { harness: "codex-cli", directory: home }, model: "openai/invalid", text: "Hello" });
  expect(response.status).toBe(400);
  const snapshot = await (await fetch(url + "/activity", { headers: { origin } })).json();
  expect(snapshot.items).toHaveLength(0);
});

it("continues the same CLI chat with a newly selected model and only the user's text", async () => {
  const first = await post({ target: { harness: "codex-cli", directory: home }, model: "openai/one", text: "Hello" });
  const receipt = await first.json();
  expect(first.status, receipt.error).toBe(202);
  const snapshot = await (await fetch(url + "/activity", { headers: { origin } })).json();
  const chat = snapshot.items.find((item: { agentId?: string }) => item.agentId === receipt.agentId);
  expect(chat.name).toMatch(/^\p{Lu}\p{Ll}+$/u);
  expect(chat.name).not.toBe("Hello");
  const target = { agentId: receipt.agentId };
  const reply = await post({ target, model: "openai/two", text: "Continue", effort: "high" });
  expect(reply.status, await reply.text()).toBe(202);
  await vi.waitFor(async () => {
    const messages = await (await fetch(url + "/agents/" + receipt.agentId + "/messages")).json();
    expect(messages.map((row: { text: string }) => row.text)).toEqual([
      "Hello", JSON.stringify({ model: "one", resumed: false, message: "Hello" }),
      "Continue", JSON.stringify({ model: "two", resumed: true, message: "Continue" })
    ]);
  }, { timeout: 5000 });
  const settings = await (await fetch(url + "/chat/options?agentId=" + receipt.agentId, { headers: { origin } })).json();
  expect(settings).toMatchObject({ model: "openai/two", effort: "high" });
}, 12_000);
