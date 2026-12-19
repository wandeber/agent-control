import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalMailError, readLocalMailbox } from "../src/rooms/mail-local.js";
import { MailRoom } from "../src/rooms/mail-room.js";

const emptyBody = async () => undefined;
const receivedAt = "2026-12-16T18:17:00.000Z";
const folders: Awaited<ReturnType<typeof readLocalMailbox>> = { mailboxes: [
  { id: "local-one", label: "Personal", messages: [{ id: "100", subject: "Example", sender: "Sender", receivedAt, unread: true }] },
  { id: "local-two", label: "Work", messages: [{ id: "200", subject: "Another", sender: "Colleague", receivedAt, unread: false }] },
] };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(cleanup.splice(0).map(dispose => dispose()));
});

async function setup(options: Parameters<typeof createRoom>[0] = {}) {
  const home = await mkdtemp(join(tmpdir(), "agent-control-mail-"));
  const fixture = createRoom({ ...options, configPath: join(home, "mail.json") });
  cleanup.push(async () => { fixture.room.close(); await rm(home, { recursive: true, force: true }); });
  return fixture;
}

function createRoom(options: {
  configPath?: string; localAvailable?: boolean; accounts?: Array<{ id: string; label: string; enabled?: boolean }>;
}) {
  const get = vi.fn(async (_service: string, id: string, path: string, _headers?: Record<string, string>) => {
    if (path.includes("$select=body")) return { body: { contentType: id === "work" ? "html" : "text", content: "<img src=private>Plain text" } };
    return { value: [
      { id: "same/id", subject: "Inbox sample", from: { emailAddress: { name: "Sender" } }, receivedDateTime: receivedAt, isRead: false },
      { id: "same/id", subject: "Duplicate API item", receivedDateTime: receivedAt },
    ] };
  });
  const accounts = {
    available: true, get, list: () => options.accounts ?? [],
    route: vi.fn(async () => { throw new Error("Unexpected Microsoft operation"); }),
  };
  const readLocal = vi.fn<typeof readLocalMailbox>(async (_source, request) => {
    if (request.mode === "authorize") return { authorized: true };
    if (request.mode === "message") return { text: "Local body" };
    return folders;
  });
  const room = new MailRoom(accounts, { ...options, readLocal });
  const route = (method: string, path = "") => room.route(method, path, emptyBody);
  return { room, route, readLocal, get };
}

describe("Mail room", () => {
  it("only requests local authorization on explicit connection and disconnects without reading", async () => {
    const { route, readLocal } = await setup({ localAvailable: true });
    expect(await route("GET")).toMatchObject({ connections: [], local: [{ source: "apple-mail", enabled: false }, { source: "outlook", enabled: false }] });
    expect(readLocal).not.toHaveBeenCalled();
    await route("POST", "/local/apple-mail");
    const result = await route("GET");
    expect(result).toMatchObject({ connections: [
      { label: "Personal", messages: [{ subject: "Example", unread: true }] },
      { label: "Work", messages: [{ subject: "Another", unread: false }] },
    ] });
    if (!("connections" in result)) throw new Error("Missing Mail connections");
    const { id } = result.connections[1].messages[0];
    expect(await route("GET", `/messages/${id}`)).toEqual({ text: "Local body", truncated: undefined });
    expect(readLocal.mock.calls.map(([, request]) => request)).toEqual([
      { mode: "authorize" },
      { mode: "list" },
      { mode: "message", accountId: "local-two", messageId: "200" },
    ]);
    await route("DELETE", "/local/apple-mail");
    expect(await route("GET")).toMatchObject({ connections: [] });
    await expect(route("GET", `/messages/${id}`)).rejects.toMatchObject({ status: 404 });
    expect(readLocal).toHaveBeenCalledTimes(3);
  });

  it("keeps denied local access disabled across later refreshes", async () => {
    const { route, readLocal } = await setup({ localAvailable: true });
    readLocal.mockRejectedValueOnce(new LocalMailError("Automation permission denied"));
    await expect(route("POST", "/local/outlook")).rejects.toThrow("Automation permission denied");
    expect(await route("POST", "/refresh")).toMatchObject({ connections: [], local: [{ enabled: false }, { enabled: false }] });
    expect(readLocal).toHaveBeenCalledTimes(1);
  });

  it("keeps the same ID in separate mailboxes and fetches only the opened plain-text body", async () => {
    const { route, get } = await setup({ accounts: [{ id: "work", label: "Work" }, { id: "personal", label: "Personal" }] });
    const result = await route("GET");
    if (!("connections" in result)) throw new Error("Missing Mail connections");
    const [work, personal] = result.connections;
    expect(work.messages).toHaveLength(1);
    expect(personal.messages).toHaveLength(1);
    expect(work.messages[0].id).not.toBe(personal.messages[0].id);
    expect(get.mock.calls.map(([, , path]) => path)).toEqual([
      expect.stringMatching(/^\/me\/mailFolders\/inbox\/messages\?\$top=30/),
      expect.stringMatching(/^\/me\/mailFolders\/inbox\/messages\?\$top=30/),
    ]);
    expect(await route("GET", `/messages/${personal.messages[0].id}`)).toEqual({ text: "<img src=private>Plain text", truncated: false });
    expect(await route("GET", `/messages/${work.messages[0].id}`)).toEqual({ text: null });
    expect(get).toHaveBeenCalledWith("mail", "personal", "/me/messages/same%2Fid?$select=body", {
      Prefer: 'outlook.body-content-type="text", IdType="ImmutableId"',
    });
  });

  it("reuses the snapshot before fifteen minutes and refreshes each account independently", async () => {
    const { route, get } = await setup({ accounts: [{ id: "work", label: "Work" }, { id: "personal", label: "Personal" }] });
    vi.useFakeTimers({ toFake: ["Date"] });
    await route("GET");
    vi.setSystemTime(Date.now() + (15 * 60 - 1) * 1_000);
    await route("GET");
    expect(get).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 1_000);
    get.mockRejectedValueOnce(new Error("Missing consent"));
    expect(await route("GET")).toMatchObject({ connections: [
      { status: "error", messages: [] },
      { status: "ready", messages: [{ subject: "Inbox sample" }] },
    ] });
    expect(get).toHaveBeenCalledTimes(4);
  });

  it("offers recent messages from enabled accounts and opens the exact choice", async () => {
    const { room, route, get } = await setup({
      accounts: [{ id: "work", label: "Work" }, { id: "personal", label: "Personal" }, { id: "disabled", label: "Off", enabled: false }],
    });
    const choices = await room.resolveMessage({ subject: "inbox sample", sender: "Sender" });
    expect(choices).toMatchObject({ status: "ambiguous_mail", total_matches: 2, candidates: [
      { account: "Work", subject: "Inbox sample", sender: "Sender" }, { account: "Personal", subject: "Inbox sample", sender: "Sender" },
    ] });
    if (!("candidates" in choices)) throw new Error("Missing choices");
    const personal = choices.candidates[1];
    expect(await room.resolveMessage({ message_id: personal.message_id })).toEqual({
      target: { messageId: personal.message_id, connectionId: personal.account_id },
    });
    expect(get.mock.calls.map(([, id, path]) => [id, path])).toEqual([
      ["work", expect.stringContaining("$top=30")], ["personal", expect.stringContaining("$top=30")],
    ]);

    const fullBody = `${"a".repeat(39_999)}😀End of the message`;
    const body = { body: { contentType: "text", content: fullBody } };
    get.mockResolvedValueOnce(body).mockResolvedValueOnce(body);
    const first = await route("GET", `/messages/${personal.message_id}`);
    if (!("text" in first) || !first.nextOffset) throw new Error("Missing next page");
    expect(first.nextOffset).toBe(39_999);
    const second = await route("GET", `/messages/${personal.message_id}/body/${first.nextOffset}`);
    if (!("text" in second)) throw new Error("Missing body");
    expect(first.text + (second.text ?? "")).toBe(fullBody);
    expect(second.nextOffset).toBeUndefined();
  });
});
