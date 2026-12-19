import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { startControlServer } from "../src/control-server.js";
import { LocalCredentialStore } from "../src/core/local-credential-store.js";
import { TeamsGraph } from "../src/rooms/teams-graph.js";
import { messageContent, type TeamsAudioLoaders } from "../src/rooms/teams-content.js";
import type { RoomSnapshot } from "../src/rooms/types.js";

const createdAt = "2026-12-16T10:00:00Z";
const longText = "Long Teams message with the original text. ".repeat(110) + "This is the end of the message.";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNgAAAAAgAB4iG8MwAAAABJRU5ErkJggg==";
const wav = Buffer.from("524946462600000057415645666d74201000000001000100803e0000007d00000200100064617461020000000000", "hex");

it("keeps Teams HTML formatting and mentions as ranges and leaves plain Teams bodies literal", () => {
  const body = messageContent('  <div><at id="0">Lina</at> <strong>bold <em>nested</em></strong><br>' +
    '<span style="font-weight: 700"><span style="font-style: italic">italic</span> bold</span> ' +
    '<a href="javascript:ignore()">unsafe</a> <a href="https://example.test/a?b=1&amp;c=2">safe</a>' +
    '<script>ignored</script><ol><li>one</li><li>two</li></ol></div>', true);
  expect(body.text).toBe("Lina bold nested\nitalic bold unsafe safe\n1. one\n2. two");
  expect(body.formatting?.map(mark => [mark.style, body.text.slice(mark.start, mark.end)])).toEqual(expect.arrayContaining([
    ["mention", "Lina"], ["bold", "bold nested"], ["italic", "nested"], ["italic", "italic"], ["bold", "italic bold"], ["link", "safe"]
  ]));
  expect(messageContent("<at>&#64;Robin</at>", true)).toMatchObject({
    text: "@Robin", formatting: [{ start: 0, end: 6, style: "mention" }]
  });
  expect(body.formatting?.filter(mark => mark.style === "link")).toMatchObject([{ href: "https://example.test/a?b=1&c=2" }]);
  expect(messageContent("**markdown** <b>HTML</b>", false)).toMatchObject({ text: "**markdown** <b>HTML</b>" });
  expect(messageContent("**markdown** <b>HTML</b>", false).formatting).toBeUndefined();
});

it("serves compatible local accounts to the desktop origin, keeping messages and channel mentions read-only", async () => {
  const root = mkdtempSync(join(tmpdir(), "teams-room-"));
  vi.stubEnv("AGENT_CONTROL_HOME", root);
  vi.stubEnv("AGENT_CONTROL_DB", join(root, "state.sqlite"));
  const script = join(root, "fixture.cjs");
  writeFileSync(script, `
    const { createInterface } = require('node:readline');
    const account = require('node:path').basename(require('node:os').homedir());
    if (process.env.TEAMS_MCP_READ_ONLY !== 'true') process.exit(1);
    const output = {
      auth_status: '✅ Authenticated as Fixture (' + account + '@example.test)',
      get_current_user: account === 'work' ? JSON.stringify({ id: 'my-account-id', userPrincipalName: 'work@example.test' }) : '❌ Unavailable',
      list_chats: JSON.stringify([{ id: 'chat', topic: 'Delivery', members: 'Avery',
        ...(account === 'other' ? { viewpoint: { lastMessageReadDateTime: '${createdAt}' } } : {}) }]),
      get_chat_messages: JSON.stringify({ messages: Array.from({ length: 58 }, (_, index) => ({
        id: String(index), from: 'Avery', createdDateTime: new Date(Date.parse('${createdAt}') - index * 1000).toISOString(),
        content: index ? '<p>Message ' + index + '</p>' : '<p>Hello &amp; welcome ' + account + '</p><p>${longText}</p>' +
          '<img src="https://tracker.invalid/pixel"><img src="../hostedContents/chat-img/$value">' +
          '<attachment id="doc"></attachment><audio><source src="../hostedContents/chat-audio/$value" type="audio/wav"></audio>' +
          '<audio src="https://tracker.invalid/audio.wav"></audio><script>never display</script>',
        attachments: index ? [] : [{ id: 'doc', name: 'Instructions.pdf', contentUrl: 'https://storage.invalid/file' }]
      })) }),
      get_my_mentions: JSON.stringify({ mentions: [{ id: 'channel-message', channelId: 'channel', teamId: 'team', from: 'Robin',
        createdDateTime: '${createdAt}', content: '<p>Review <at id="0">Avery</at></p><img src="../hostedContents/inline/$value"><img src="./hostedContents/inline/$value">' }] }),
      list_channels: JSON.stringify([{ id: 'channel', displayName: 'Editorial' }]),
      download_message_hosted_content: JSON.stringify({ contents: [{ id: 'inline', base64Data: '${png}' }] }),
      download_chat_hosted_content: JSON.stringify({ contents: [{ id: 'chat-img', base64Data: '${png}' },
        { id: 'chat-audio', base64Data: '${wav.toString("base64")}' }] })
    };
    function search(query) {
      const read = [{ id: '0', chatId: 'other-chat' }, { id: '2', chatId: 'chat' }, { id: '3', chatId: 'chat' },
        { id: 'channel-message', channelId: 'channel' }];
      const unread = [{ id: '3', chatId: 'chat' }, { id: '4', chatId: 'chat' }];
      if (query === 'IsRead:true') return JSON.stringify({ results: read });
      if (query === 'IsRead:false') return JSON.stringify({ results: unread });
      if (query === 'from:work@example.test') return JSON.stringify({ results: [
        { id: '1', chatId: 'chat', fromUserId: 'my-account-id' },
        { id: '5', chatId: 'chat', fromUserId: 'another-account-id' },
        { id: '6', chatId: 'other-chat', fromUserId: 'my-account-id' },
        { id: '7', chatId: 'chat', from: 'Avery' },
        { id: '8', chatId: 'chat', fromUserId: 'my-account-id' }, { id: '8', chatId: 'chat', fromUserId: 'conflicting-account-id' }
      ] });
      return '❌ Unexpected search query';
    }
    createInterface({ input: process.stdin }).on('line', line => {
      const request = JSON.parse(line);
      if (request.id === undefined) return;
      let result;
      if (request.method === 'initialize') result = { protocolVersion: request.params.protocolVersion,
        capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
      if (request.method === 'tools/list') result = { tools: [...Object.keys(output), 'search_messages', ...(account === 'write' ? ['send_chat_message'] : [])]
        .map(name => ({ name, inputSchema: { type: 'object' } })) };
      if (request.method === 'tools/call') result = { content: [{ type: 'text', text: request.params.name === 'search_messages'
        ? search(request.params.arguments.query) : output[request.params.name] }] };
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
    });`);
  mkdirSync(join(root, "rooms"));
  writeFileSync(join(root, "rooms", "teams.json"), JSON.stringify({ version: 1, connections: ["work", "other", "write"].map(id => ({
    id, label: id, command: process.execPath, args: [script], accountHome: join(root, id)
  })) }));
  const origin = "http://localhost:43991";
  const desktop = await startControlServer({ host: "localhost", port: 0, uiOrigin: origin, desktop: true });
  try {
    const url = `http://localhost:${(desktop.server.address() as AddressInfo).port}/api/control/rooms/teams`;
    expect((await fetch(url, { headers: { origin: "https://example.test" } })).status).toBe(403);
    const response = await fetch(url, { headers: { origin } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const room = await response.json() as RoomSnapshot;
    expect(room.local.status).toBe("configured");
    const [work, other, write] = room.connections;
    expect(work).toMatchObject({ status: "ready", mode: "local" });
    expect(work.messages).toHaveLength(50);
    expect(work.messages[10].text).toBe("Message 10");
    expect(work.messages[0]).toMatchObject({ author: "Avery", conversation: { name: "Delivery" },
      text: `Hello & welcome work\n${longText}`, unread: null,
      attachments: [{ kind: "file", name: "Instructions.pdf" }, { kind: "image" }, { kind: "image", image: { mimeType: "image/png", base64: png } },
        { kind: "file", name: "Audio message" }, { kind: "audio", audio: { name: "Audio message" } }] });
    expect(work.accountLabel).toBe("work@example.test");
    expect(work.messages[1].fromSelf).toBe(true);
    for (const index of [0, 5, 6, 7, 8]) expect(work.messages[index].fromSelf).toBeUndefined();
    expect(other.messages[1].fromSelf).toBeUndefined();
    const audio = work.messages[0].attachments!.find(item => item.kind === "audio")!;
    expect((await fetch(`${url}/audio/${audio.audio.id}`, { headers: { origin: "https://example.test" } })).status).toBe(403);
    expect((await fetch(`${url}/audio/${"0".repeat(64)}`, { headers: { origin } })).status).toBe(404);
    const clip = await fetch(`${url}/audio/${audio.audio.id}`, { headers: { origin } });
    expect(clip.headers.get("content-type")).toBe("audio/wav");
    expect(Buffer.from(await clip.arrayBuffer())).toEqual(wav);
    expect(other.messages[0].id).not.toBe(work.messages[0].id);
    expect(other.messages[0].text).toContain("other");
    expect(work.messages.slice(2, 6).map(message => message.unread)).toEqual([false, null, true, null]);
    expect(other.messages[4].unread).toBe(false);
    expect(work.mentions[0]).toMatchObject({ author: "Robin", conversation: { name: "Editorial", kind: "channel" }, mention: true, unread: false,
      text: "Review Avery", formatting: [{ start: 7, end: 12, style: "mention" }], attachments: [
        { kind: "image", image: { mimeType: "image/png", base64: png } }, { kind: "image", image: { mimeType: "image/png", base64: png } }
      ] });
    expect(write).toMatchObject({ status: "unavailable", messages: [], mentions: [] });
    expect(JSON.stringify(room)).not.toMatch(/tracker[.]invalid|storage[.]invalid|never display/);
  } finally {
    await desktop.close();
    vi.unstubAllEnvs();
    rmSync(root, { force: true, recursive: true });
  }
});

it.skipIf(process.platform === "win32")("uses device sign-in and keeps soft refresh, message reads, and disconnect scoped to the selected Microsoft account", async () => {
  const root = mkdtempSync(join(tmpdir(), "teams-accounts-"));
  const store = new LocalCredentialStore({ getBridgeGrant: () => null, getOrchestratorAction: () => null }, join(root, "credentials"));
  let now = Date.parse(createdAt);
  let lastMessageReadDateTime = "2026-12-16T09:00:00Z";
  let device = 0;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "login.microsoftonline.com") {
      const params = init?.body as URLSearchParams;
      if (url.pathname.endsWith("/devicecode")) {
        expect(params.get("scope")).toBe("https://graph.microsoft.com/Chat.Read https://graph.microsoft.com/User.Read offline_access");
        device++;
        return Response.json({ device_code: `private-device-${device}`, user_code: `CODE-${device}`, expires_in: 900, interval: 5,
          verification_uri: "https://microsoft.com/devicelogin" });
      }
      if (params.get("grant_type") === "refresh_token") {
        const account = params.get("refresh_token")?.slice(-1);
        return Response.json({ access_token: `access-${account}`, refresh_token: `rotated-${account}`, expires_in: 3600 });
      }
      const account = params.get("device_code")?.slice(-1);
      return Response.json({ access_token: `access-${account}`, refresh_token: `refresh-${account}`, expires_in: 100, scope: "Chat.Read User.Read" });
    }
    expect(url.hostname).toBe("graph.microsoft.com");
    const account = new Headers(init?.headers).get("authorization")?.slice(-1);
    if (url.pathname === "/v1.0/me") return Response.json({ id: `user-${account}`, userPrincipalName: `fixture${account}@example.test` });
    if (url.pathname === "/v1.0/me/chats") return Response.json({ value: [{ id: "chat", topic: "Production", viewpoint: { lastMessageReadDateTime } }] });
    if (url.pathname === "/v1.0/chats/chat/messages") return Response.json({ value: [{ id: "message", createdDateTime: createdAt,
      from: { user: { displayName: "Robin" } }, mentions: [{ mentioned: { user: { id: `user-${account}` } } }], body: { contentType: "html",
        content: `<p>Review <at>Fixture</at></p><p>${longText}</p><img src="https://graph.microsoft.com/v1.0/chats/chat/messages/message/hostedContents/inline/$value"><img src="../hostedContents/inline-2/$value"><audio src="../hostedContents/voice/$value"></audio>` },
      attachments: [{ id: "doc", name: "Notes.pdf", contentType: "reference", contentUrl: "https://storage.invalid/notes" }] },
      { id: "own", createdDateTime: "2026-12-16T09:59:00Z", from: { user: { id: `user-${account}`, displayName: "Robin" } },
        body: { contentType: "text", content: "Own message" } },
      { id: "native-voice", createdDateTime: "2026-12-16T09:58:00Z", from: { user: { id: "other-user", displayName: "Robin" } },
        body: { contentType: "html", content: '<div><span itemid="a31031ece45946be988be560a74322f3" itemscope itemtype="http://schema.skype.com/InputExtension"></span></div>' } }] });
    if (/\/hostedContents\/inline(?:-2)?\/\$value$/.test(url.pathname)) return new Response(Buffer.from(png, "base64"));
    if (url.pathname === "/v1.0/chats/chat/messages/message/hostedContents/voice/$value") return new Response(wav);
    if (url.pathname === "/v1.0/chats/chat/messages/native-voice/hostedContents") return Response.json({ value: [{ id: "resolved-voice" }] });
    if (url.pathname === "/v1.0/chats/chat/messages/native-voice/hostedContents/a31031ece45946be988be560a74322f3/$value") return new Response(null, { status: 404 });
    if (url.pathname === "/v1.0/chats/chat/messages/native-voice/hostedContents/resolved-voice/$value") return new Response(wav);
    if (url.pathname === "/v1.0/search/query") return Response.json({ value: [{ hitsContainers: [{ hits: [{ summary: "Channel mention", resource: {
      id: "mention", createdDateTime: createdAt, from: { emailAddress: { name: "Avery" } }, channelIdentity: { channelId: "channel" }
    } }] }] }] });
    throw new Error(`Unknown fixture endpoint ${url.pathname}`);
  };
  try {
    const graph = new TeamsGraph(store, new AbortController().signal, request, () => now);
    const fields = { tenant: "organizations", clientId: "f1ded6a0-ee7f-4ac4-80a3-ad6634bfa2e1" };
    const signIn = await graph.start(fields);
    const second = await graph.start(fields);
    expect(JSON.stringify(signIn)).not.toContain("private-device");
    expect(await graph.poll(signIn.id)).toMatchObject({ status: "pending" });
    now += 5_000;
    const connected = await graph.poll(signIn.id);
    await graph.poll(second.id);
    expect(connected).toMatchObject({ status: "connected" });
    const accounts = store.listTeamsAccounts();
    expect(accounts.map(account => account.label).sort()).toEqual(["fixture1@example.test", "fixture2@example.test"]);
    const first = accounts.find(account => account.userId === "user-1")!;
    const credential = join(root, "credentials", "teams-accounts", `${first.id}.json`);
    expect(statSync(credential).mode & 0o777).toBe(0o600);
    now += 41_000;
    const audio: TeamsAudioLoaders = new Map();
    const room = await graph.read(first, audio);
    expect(room.status).toBe("ready");
    expect(room.messages[0]).toMatchObject({ unread: true, mention: true, author: "Robin", conversation: { name: "Production" },
      text: `Review Fixture\n${longText}`, attachments: [{ kind: "file", name: "Notes.pdf" },
        { kind: "image", image: { mimeType: "image/png" } }, { kind: "image", image: { mimeType: "image/png" } }, { kind: "audio" }] });
    const entry = room.messages[0].attachments!.find(item => item.kind === "audio")!;
    expect(await audio.get(entry.audio.id)!.load(new AbortController().signal)).toEqual({ mimeType: "audio/wav", bytes: wav });
    const native = room.messages[2].attachments!.find(item => item.kind === "audio")!;
    expect(await audio.get(native.audio.id)!.load(new AbortController().signal)).toEqual({ mimeType: "audio/wav", bytes: wav });
    expect(room.messages[1]).toMatchObject({ unread: null, fromSelf: true });
    expect(room.mentions).toEqual(expect.arrayContaining([expect.objectContaining({ author: "Avery", text: "Channel mention", excerpt: true, unread: null })]));
    lastMessageReadDateTime = createdAt;
    const refreshed = await graph.read(first);
    expect(refreshed.messages[0]).toMatchObject({ id: room.messages[0].id, unread: false });
    expect(refreshed.mentions).toEqual(expect.arrayContaining([expect.objectContaining({ id: room.messages[0].id, unread: false })]));
    expect(JSON.stringify(room)).not.toMatch(/access-1|rotated-1|storage[.]invalid/);
    expect(store.readTeamsAccount(first.id)?.refreshToken).toBe("rotated-1");
    graph.disconnect(first.id);
    expect(await audio.get(entry.audio.id)!.load(new AbortController().signal)).toBeUndefined();
    expect(store.listTeamsAccounts().map(account => account.label)).toEqual(["fixture2@example.test"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
