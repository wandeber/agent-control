import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { request, type IncomingMessage } from "node:http";
import { request as secureRequest } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startControlServer } from "../src/control-server.js";
import { dispatchOfficeConsoleCommand, OfficeConsoleBroker, OFFICE_CONSOLE_POLL } from "../src/office-console-broker.js";
import type { InboxView } from "../src/office-inbox-protocol.js";
import type { WidgetResult } from "../src/office-widget-protocol.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createController } from "../src/core/factory.js";
import { createMcpSession } from "../src/mcp-server.js";
import { SqliteStore } from "../src/storage/sqlite-store.js";
import { UserQuestions } from "../src/core/user-questions.js";
import { createWindowsOfficeListener, windowsOfficeClientOptions } from "../src/office-console-windows-ipc.js";

type Receipt = { id: string; status: "applied" | "unavailable"; message?: string; inbox?: InboxView; widget?: WidgetResult };
type BrowserCommand = { id: string; expiresAt: number; action: string; target?: unknown };

const windows = process.platform === "win32";
const ipcTimeout = windows ? 30_000 : 5_000;
const deliveryWait = { timeout: windows ? 9_000 : 1_000 };

describe.skipIf(!windows && process.geteuid === undefined)("Office browser console commands", () => {
  let home: string;
  let servers: Awaited<ReturnType<typeof startControlServer>>[];

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "agent-control-office-test-"));
    servers = [];
    vi.stubEnv("AGENT_CONTROL_HOME", home);
    if (windows) vi.stubEnv("LOCALAPPDATA", home);
    vi.stubEnv("AGENT_CONTROL_DB", join(home, "state.sqlite"));
  });

  afterEach(async () => {
    await Promise.all(servers.map(server => server.close()));
    rmSync(home, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  async function consoleServer(origin: string, desktop = false) {
    const running = await startControlServer({ host: "localhost", port: 0, uiOrigin: origin, desktop });
    servers.push(running);
    const url = `http://localhost:${(running.server.address() as AddressInfo).port}${OFFICE_CONSOLE_POLL}`;
    return (input: { tabId: string; pageId: string; visible: boolean; focused: boolean; inboxViewId?: string; receipt?: Receipt }, requestOrigin = origin) => fetch(url, {
      method: "POST",
      headers: { origin: requestOrigin, "content-type": "application/json" },
      body: JSON.stringify(input),
    });
  }

  function aPage(focused = true) {
    return { tabId: randomUUID(), pageId: randomUUID(), visible: true, focused };
  }

  it("uses the focused console across two servers for the same database and guards its poll", async () => {
    const first = await consoleServer("http://localhost:3888");
    const second = await consoleServer("http://localhost:3889");
    const other = aPage(false);
    const focus = aPage();
    expect((await first(other, "http://localhost:3889")).status).toBe(403);
    expect((await first(other)).status).toBe(200);
    expect((await second(focus)).status).toBe(200);

    if (!windows) {
      const alias = join(home, "alias.sqlite");
      symlinkSync(join(home, "state.sqlite"), alias);
      vi.stubEnv("AGENT_CONTROL_DB", alias);
    }
    const result = dispatchOfficeConsoleCommand({ action: "navigate", destination: { view: "building", company: "General" } });
    const command = await vi.waitFor(async () => {
      const delivery = await (await second(focus)).json() as { command?: BrowserCommand };
      expect(delivery.command).toBeDefined();
      return delivery.command!;
    }, deliveryWait);
    expect(command).toMatchObject({ action: "navigate", target: { view: "building", companyId: "company" } });
    expect(command.expiresAt).toBeGreaterThan(Date.now());
    expect(await (await first(other)).json()).toEqual({});
    await second({ ...focus, receipt: { id: command.id, status: "applied" } });
    await expect(result).resolves.toMatchObject({ status: "applied", commandId: command.id });
  }, ipcTimeout);

  it("targets a visible desktop even when Safari also has focus and never redirects to Safari when hidden", async () => {
    const browser = await consoleServer("http://localhost:3888");
    const desktop = await consoleServer("http://localhost:3889", true);
    const tab = aPage();
    const main = { ...aPage(), desktop: true };
    await browser(tab);
    await desktop(main);
    const result = dispatchOfficeConsoleCommand({ action: "navigate", destination: { view: "building" } }, undefined, "desktop");
    const command = await vi.waitFor(async () => {
      const { command } = await (await desktop(main)).json() as { command?: BrowserCommand };
      expect(command).toBeDefined();
      return command!;
    }, deliveryWait);
    expect(await (await browser(tab)).json()).toEqual({});
    await desktop({ ...main, receipt: { id: command.id, status: "applied" } });
    await expect(result).resolves.toMatchObject({ status: "applied" });
    await desktop({ ...main, visible: false });
    await expect(dispatchOfficeConsoleCommand({ action: "reload" }, undefined, "desktop")).resolves.toMatchObject({ status: "no_console" });
  }, ipcTimeout);

  it("binds a preview to the actual desktop card and refuses a stale selection", async () => {
    const poll = await consoleServer("http://localhost:3889", true);
    const main = { ...aPage(), desktop: true, inboxViewId: randomUUID() };
    const store = new SqliteStore();
    const { question_id } = new UserQuestions(store, () => {}).askThread(
      { id: "design", name: "Ada", project: "Studio", directory: null },
      { request_key: "mix", title: "Audio", questions: [{ id: "reply", prompt: "Which mix?", options: [{ id: "dry", label: "Dry" }] }] }
    );
    store.close();
    const inbox = { view_id: main.inboxViewId, question_id, items: [{ id: "reply", selected_option_ids: ["dry"] }],
      selected_attachment_id: "review_a", audio: { playing: true, current_time: 2.4 } };
    await poll(main);
    const inspect = dispatchOfficeConsoleCommand({ action: "inbox", operation: { op: "view" } }, undefined, "desktop");
    const id = await vi.waitFor(async () => {
      const { command } = await (await poll(main)).json();
      expect(command).toMatchObject({ action: "inbox", operation: { op: "view" } });
      return command.id;
    }, deliveryWait);
    await poll({ ...main, receipt: { id, status: "applied", inbox } });
    await expect(inspect).resolves.toMatchObject({ status: "applied", console: "desktop", inbox });
    const select = dispatchOfficeConsoleCommand({ action: "inbox",
      operation: { op: "select", question_id, view_id: inbox.view_id, item_id: "reply", option_id: "dry" } }, undefined, "desktop");
    const switched = { ...main, inboxViewId: randomUUID() };
    let done = false;
    void select.then(() => { done = true; });
    await vi.waitFor(async () => {
      expect(await (await poll(switched)).json()).toEqual({});
      expect(done).toBe(true);
    }, deliveryWait);
    await expect(select).resolves.toMatchObject({ status: "unavailable", message: expect.stringContaining("changed") });
    expect(await (await poll(main)).json()).toEqual({});
  }, ipcTimeout);

  it("opens Mail in the main desktop and requires a receipt from the matching reader", async () => {
    const browser = await consoleServer("http://localhost:3888");
    const messageId = "a".repeat(64);
    const connectionId = "b".repeat(64);
    const desktop = new OfficeConsoleBroker(async () => ({ status: "not_found", message: "Unused in this test" }),
      true, undefined, async () => ({ target: { messageId, connectionId } }));
    await desktop.start();
    try {
      const tab = aPage();
      const main = { ...aPage(false), desktop: true };
      await browser(tab);
      await expect(dispatchOfficeConsoleCommand({ action: "open_mail", destination: { message_id: messageId } }))
        .resolves.toMatchObject({ status: "no_console" });
      desktop.poll(main);
      const result = dispatchOfficeConsoleCommand({ action: "open_mail", destination: { message_id: messageId } });
      const command = await vi.waitFor(() => {
        const { command } = desktop.poll(main);
        expect(command).toMatchObject({ action: "open_mail", target: { messageId, connectionId } });
        return command!;
      }, deliveryWait);
      expect(await (await browser(tab)).json()).toEqual({});
      const receipt = { id: command.id, status: "applied" as const };
      desktop.poll({ ...main, pageId: randomUUID(), receipt: { ...receipt, status: "unavailable" } });
      desktop.poll({ ...main, mailReaderId: command.id, receipt });
      await expect(result).resolves.toEqual({ status: "applied", commandId: command.id, console: "desktop" });
    } finally { desktop.close(); }
  }, ipcTimeout);

  it("discovers widget actions through MCP and only applies them on the intended desktop", async () => {
    const browser = await consoleServer("http://localhost:3888");
    const desktop = await consoleServer("http://localhost:3889", true);
    const tab = aPage(), main = { ...aPage(false), desktop: true };
    await browser(tab);
    await desktop(main);
    const { controller, store } = createController(undefined, { interactiveOnly: true });
    const mcp = createMcpSession(controller, store);
    const client = new Client({ name: "widget-operator", version: "1" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcp.server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const identity = { threadId: randomUUID() };
      const discover = await client.callTool({ name: "widget_actions_list", arguments: {}, _meta: identity });
      expect(discover.isError).not.toBe(true);
      expect(JSON.parse((discover.content as { text: string }[])[0].text)).toMatchObject({
        scope: "visible_desktop", provider_writes: false, widgets: [
          { widget: "teams", actions: expect.arrayContaining([expect.objectContaining({ operation: "mark_all_seen" })]) },
          { widget: "telegram" }
        ]
      });
      const action = { widget: "teams", operation: "mark_seen", message_id: "fixture-message" } as const;
      const noOperator = await client.callTool({ name: "widget_action_run", arguments: action });
      expect(noOperator.isError).toBe(true);
      const run = client.callTool({ name: "widget_action_run", arguments: action, _meta: identity });
      const id = await vi.waitFor(async () => {
        const { command } = await (await desktop(main)).json();
        expect(command).toMatchObject({ action: "widget", operation: action });
        return command.id;
      }, deliveryWait);
      expect(await (await browser(tab)).json()).toEqual({});
      await desktop({ ...main, pageId: randomUUID(), receipt: { id, status: "unavailable" } });
      await desktop({ ...main, receipt: { id, status: "applied", widget: action } });
      const result = await run;
      expect(JSON.parse((result.content as { text: string }[])[0].text)).toMatchObject({
        status: "applied", console: "desktop", widget: action
      });
    } finally { await client.close(); await mcp.close(); await controller.dispose(); store.close(); }
  }, ipcTimeout);

  it("declines ambiguous consoles and accepts a reload receipt only from the new visible page", async () => {
    const poll = await consoleServer("http://localhost:3888");
    const active = aPage(false);
    const other = aPage(false);
    await poll(active);
    await poll(other);
    await expect(dispatchOfficeConsoleCommand({ action: "reload" })).resolves.toMatchObject({ status: "ambiguous_console" });

    await poll({ ...other, visible: false });
    const result = dispatchOfficeConsoleCommand({ action: "reload" });
    const command = await vi.waitFor(async () => {
      const delivery = await (await poll(active)).json() as { command?: BrowserCommand };
      expect(delivery.command).toBeDefined();
      return delivery.command!;
    }, deliveryWait);
    expect(command.action).toBe("reload");
    const receipt = { id: command.id, status: "applied" as const };
    expect(await (await poll({ ...active, receipt })).json()).toMatchObject({ command: { id: command.id } });
    const reloaded = { ...active, pageId: randomUUID() };
    expect(await (await poll({ ...reloaded, visible: false, receipt })).json()).toEqual({});
    expect(await (await poll(reloaded)).json()).toEqual({});
    await poll({ ...reloaded, receipt: { ...receipt, message: "New page ready" } });
    await expect(result).resolves.toMatchObject({ status: "applied", commandId: command.id, message: "New page ready" });
  }, ipcTimeout);

  it("returns no console before a browser connects and reports a queued command without a receipt", async () => {
    const poll = await consoleServer("http://localhost:3888");
    await expect(dispatchOfficeConsoleCommand({ action: "reload" })).resolves.toMatchObject({ status: "no_console" });

    await poll(aPage());
    await expect(dispatchOfficeConsoleCommand({ action: "reload" })).resolves.toMatchObject({ status: "queued", commandId: expect.any(String) });
  }, Math.max(ipcTimeout, 8_000));

  it("excludes a visible console registered for a different state database", async () => {
    const poll = await consoleServer("http://localhost:3888");
    expect((await poll(aPage())).status).toBe(200);

    vi.stubEnv("AGENT_CONTROL_DB", join(home, "second.sqlite"));
    await consoleServer("http://localhost:3889");
    await expect(dispatchOfficeConsoleCommand({ action: "reload" })).resolves.toMatchObject({ status: "no_console" });
  }, ipcTimeout);
});

it("accepts HTTPS over the private IPC channel only with the registration key", async () => {
  const id = randomUUID();
  const socketPath = windows ? String.raw`\\.\pipe\agent-control-test-${id}` : `/tmp/agent-control-test-${id}.sock`;
  const key = randomBytes(32);
  const listener = createWindowsOfficeListener(key, (_incoming, outgoing) => outgoing.end("authenticated"));
  listener.listen(socketPath);
  await once(listener, "listening");
  const fetchIpc = (key?: Buffer) => new Promise<string>((resolve, reject) => {
    const options = { socketPath, path: "/consoles", agent: false, signal: AbortSignal.timeout(3_000) };
    const receive = (response: IncomingMessage) => {
      response.setEncoding("utf8").once("data", resolve);
      response.once("error", reject);
    };
    const outgoing = key
      ? secureRequest({ ...options, ...windowsOfficeClientOptions(key) }, receive)
      : request(options, receive);
    outgoing.once("error", reject).end();
  });

  try {
    await expect(fetchIpc()).rejects.not.toMatchObject({ name: "AbortError" });
    await expect(fetchIpc(randomBytes(32))).rejects.not.toMatchObject({ name: "AbortError" });
    await expect(fetchIpc(key)).resolves.toBe("authenticated");
  } finally {
    listener.close();
    listener.closeAllConnections();
  }
});
