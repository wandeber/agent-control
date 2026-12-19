import { EventEmitter } from "node:events";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { TelegramKeychainAccessError, TelegramRoom, type TelegramRegistration } from "../src/rooms/telegram-room.js";
import { TelegramState, type TelegramClient } from "../src/rooms/telegram-native.js";
import type { TelegramChatHistory, TelegramSnapshot } from "../src/rooms/telegram-types.js";

const emptyBody = async () => undefined;
const registeredProject = { apiId: "12345", apiHash: "a".repeat(32) };
function privateStore(initial?: typeof registeredProject): TelegramRegistration {
  let project = initial;
  return {
    async read() { return project; },
    async write(next) { project = next; },
    async remove() { project = undefined; }
  };
}
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const synthetic = (id: number, text: string, extra = {}) => ({ _: "message", id, chat_id: 21, date: 1_798_000_000,
  content: { _: "messageText", text: { text } }, is_outgoing: false, sender_id: { _: "messageSenderUser", user_id: 73 }, ...extra });

class TelegramFixture extends EventEmitter {
  chat = { _: "chat", id: 21, title: "Sample conversation", type: { _: "chatTypePrivate" }, unread_count: 2,
    has_protected_content: false, last_read_inbox_message_id: 0, last_message: synthetic(1, "First message") };
  archive: typeof this.chat[] = [];
  history = [this.chat.last_message, synthetic(2, "Fixture private content", { can_be_saved: false })];
  otherHistory = new Map<number, typeof this.history>();
  historyPageSize = Infinity;
  calls: { _: string; chat_id?: number }[] = [];
  phone?: string;
  code?: string;
  logout = false;
  profile = true;
  optionId?: string;
  audioPath?: string;

  auth(type: string) { this.emit("update", { _: "updateAuthorizationState", authorization_state: { _: `authorizationState${type}` } }); }
  async invoke(request: { _: string; chat_id?: number; chat_list?: { _: string }; from_message_id?: number; phone_number?: string; code?: string;
    message_id?: number; file_id?: number }) {
    this.calls.push({ _: request._, chat_id: request.chat_id });
    switch (request._) {
      case "getChats": {
        const chats = request.chat_list?._ === "chatListArchive" ? this.archive : [this.chat];
        return { total_count: chats.length, chat_ids: chats.map(chat => chat.id) };
      }
      case "getChat": return request.chat_id === this.chat.id ? this.chat : this.archive.find(chat => chat.id === request.chat_id);
      case "getUser": return { first_name: "Sample", last_name: "Author" };
      case "getMe": if (this.profile) return { id: 42, first_name: "Sample", last_name: "Account" }; throw new Error("Unavailable profile");
      case "getOption": return this.optionId ? { _: "optionValueInteger", value: this.optionId } : { _: "optionValueEmpty" };
      case "getChatHistory": {
        const messages = request.chat_id === this.chat.id ? this.history : this.otherHistory.get(request.chat_id!);
        if (!messages) throw new Error("Fixture history unavailable");
        const cursor = request.from_message_id ?? 0;
        return { messages: messages.filter(message => !cursor || message.id <= cursor).slice(0, this.historyPageSize) };
      }
      case "loadChats": throw Object.assign(new Error("No additional fixture chats"), { code: 404 });
      case "getMessage": return (request.chat_id === this.chat.id ? this.history : this.otherHistory.get(request.chat_id!))
        ?.find(message => message.id === request.message_id);
      case "downloadFile": return { id: request.file_id, local: { path: this.audioPath, is_downloading_completed: true } };
      case "setAuthenticationPhoneNumber": this.phone = request.phone_number; this.auth("WaitCode"); return { _: "ok" };
      case "checkAuthenticationCode": this.code = request.code; this.auth("Ready"); return { _: "ok" };
      case "logOut": this.logout = true; this.auth("LoggingOut"); await this.close(); return { _: "ok" };
      default: throw new Error("Unexpected operation in the read-only Telegram fixture");
    }
  }
  async close() { this.emit("close"); }
}

async function privateFixture() {
  const privateRoot = await mkdtemp(join(tmpdir(), "agent-control-tg-"));
  cleanups.push(() => rm(privateRoot, { recursive: true, force: true }));
  const client = new TelegramFixture();
  let starts = 0;
  const room = new TelegramRoom({ registration: privateStore(registeredProject), privateRoot, createClient: async (_project, state) => {
    starts++;
    await state.encryptionKey();
    return client as unknown as TelegramClient;
  } });
  cleanups.push(() => room.close());
  return { room, client, privateRoot, starts: () => starts };
}

const snapshot = (room: TelegramRoom) => room.route("GET", "", emptyBody) as Promise<TelegramSnapshot>;

test("keeps background Keychain reads silent and resumes the saved session after explicit authorization", async () => {
  const privateRoot = await mkdtemp(join(tmpdir(), "agent-control-tg-"));
  cleanups.push(() => rm(privateRoot, { recursive: true, force: true }));
  const state = new TelegramState(privateRoot);
  const originalKey = await state.encryptionKey();
  await state.connected();
  const client = new TelegramFixture();
  let reads = 0, authorizations = 0, starts = 0;
  const room = new TelegramRoom({
    privateRoot,
    registration: {
      ...privateStore(registeredProject),
      async read() { reads++; throw new TelegramKeychainAccessError(); },
      async authorize() {
        authorizations++;
        if (authorizations === 1) throw new TelegramKeychainAccessError();
        return registeredProject;
      }
    },
    createClient: async (_project, savedState) => {
      starts++;
      expect(await savedState.encryptionKey()).toEqual(originalKey);
      return client as unknown as TelegramClient;
    }
  });
  cleanups.push(() => room.close());
  const authorize = () => room.route("POST", "/registration/authorize", emptyBody);
  await expect(authorize()).rejects.toMatchObject({ status: 409 });
  for (const blocked of await Promise.all([snapshot(room), snapshot(room), snapshot(room)])) {
    expect(blocked).toMatchObject({ status: "unavailable", keychainAccessRequired: true });
  }
  expect(reads).toBe(1);
  expect(authorizations).toBe(0);
  expect(starts).toBe(0);
  expect(await state.wasConnected()).toBe(true);

  await expect(authorize()).rejects.toMatchObject({ status: 503 });
  expect(await snapshot(room)).toMatchObject({ keychainAccessRequired: true });
  expect(reads).toBe(1);
  const refresh = () => room.route("GET", "", emptyBody, new URLSearchParams({ refresh: "1" }));
  await Promise.all([refresh(), refresh(), snapshot(room)]);
  expect(reads).toBe(2);
  const pending = authorize();
  await expect(authorize()).rejects.toMatchObject({ status: 409 });
  await pending;
  expect(await snapshot(room)).toMatchObject({ status: "connecting", keychainAccessRequired: undefined });
  expect(starts).toBe(1);
  client.auth("Ready");
  expect(await snapshot(room)).toMatchObject({ status: "connected" });
  expect(authorizations).toBe(2);
  expect(reads).toBe(2);
});

// The native app uses the current challenge, never a cached or unrelated auth form.
test("connects a dedicated read-only account, checks the active sign-in step and signs out", async () => {
  const { room, client, privateRoot, starts } = await privateFixture();
  expect(await snapshot(room)).toMatchObject({ status: "disconnected", chats: [] });
  expect(starts()).toBe(0);
  await room.route("POST", "/sign-in", emptyBody);
  client.auth("WaitPhoneNumber");
  const phone = await snapshot(room);
  await room.route("POST", "/sign-in/answer", async () => ({ challenge: phone.challenge, value: "+15550100000" }));
  const code = await snapshot(room);
  await expect(room.route("POST", "/sign-in/answer", async () => ({ challenge: phone.challenge, value: "0000" }))).rejects.toMatchObject({ status: 409 });
  expect(client.code).toBeUndefined();

  await room.route("POST", "/sign-in/answer", async () => ({ challenge: code.challenge, value: "00123" }));
  expect(client.phone).toBe("+15550100000");
  expect(client.code).toBe("00123");
  expect(await snapshot(room)).toMatchObject({ status: "connected", account: "Sample Account", chats: [{ unread: 2 }] });
  expect((await stat(join(privateRoot, "telegram", "encryption-key"))).mode & 0o777).toBe(0o600);
  const history = await room.route("GET", "/chats/21", emptyBody) as TelegramChatHistory;
  expect(history.messages).toMatchObject([{ text: "First message" }, { text: "Protected message" }]);
  client.chat.has_protected_content = true;
  await expect(room.route("GET", "/chats/21", emptyBody)).rejects.toMatchObject({ status: 409 });
  await expect(room.route("POST", "/chats/21", emptyBody)).rejects.toMatchObject({ status: 404 });

  await room.route("DELETE", "/connection", emptyBody);
  expect(client.logout).toBe(true);
  expect(await snapshot(room)).toMatchObject({ status: "disconnected", chats: [] });
});

test("wakes a waiting console on a TDLib message update and preserves a revision when it reconnects", async () => {
  const { room, client } = await privateFixture();
  await room.route("POST", "/sign-in", emptyBody);
  client.auth("Ready");
  const before = await snapshot(room);
  const wait = room.route("GET", "/events", emptyBody, new URLSearchParams({ since: before.revision }));

  client.chat.last_message = synthetic(3, "New fixture message");
  client.emit("update", { _: "updateNewMessage", message: client.chat.last_message });
  const event = await wait;
  expect(event).toEqual({ revision: expect.not.stringMatching(before.revision) });
  expect(await snapshot(room)).toMatchObject({ chats: [{ latest: { text: "New fixture message" } }] });
  expect(await room.route("GET", "/events", emptyBody, new URLSearchParams({ since: before.revision }))).toEqual(event);
});

test("shows verified incoming unread messages from main and archived chats and removes provider reads", async () => {
  const { room, client } = await privateFixture();
  client.history = [
    synthetic(9, "Outgoing", { is_outgoing: true }),
    synthetic(8, "Main unread"),
    synthetic(7, "Protected text", { can_be_saved: false }),
    synthetic(6, "Already read")
  ];
  client.chat.last_read_inbox_message_id = 6;
  client.chat.last_message = client.history[0];
  const archived = synthetic(8, "Archive unread", { chat_id: 22, date: 1_798_000_001 });
  client.archive.push({ ...client.chat, id: 22, title: "Archived conversation", last_message: archived, unread_count: 1 },
    { ...client.chat, id: 23, title: "Protected conversation", has_protected_content: true },
    { ...client.chat, id: 24, title: "Secret conversation", type: { _: "chatTypeSecret" } });
  client.otherHistory.set(22, [archived]);
  await room.route("POST", "/sign-in", emptyBody);
  client.auth("Ready");
  client.emit("update", { _: "updateConnectionState", state: { _: "connectionStateReady" } });

  const before = await snapshot(room);
  expect(before.unread?.messages).toMatchObject([
    { text: "Archive unread", chatId: "22", chatTitle: "Archived conversation", author: "Sample Author" },
    { text: "Main unread", chatId: "21", chatTitle: "Sample conversation", author: "Sample Author" }
  ]);
  const [archiveMessage, mainMessage] = before.unread!.messages;
  expect(archiveMessage.id).not.toBe(mainMessage.id);
  expect(client.calls.filter(call => call._ === "getChatHistory").map(call => call.chat_id).sort()).toEqual([21, 22]);

  client.chat.unread_count = 0;
  client.chat.last_read_inbox_message_id = 8;
  const waiting = room.route("GET", "/events", emptyBody, new URLSearchParams({ since: before.revision }));
  client.emit("update", { _: "updateChatReadInbox", chat_id: 21, unread_count: 0, last_read_inbox_message_id: 8 });
  await waiting;
  expect((await snapshot(room)).unread?.messages).toEqual([archiveMessage]);
  expect(client.calls.map(call => call._)).not.toContain("viewMessages");
  expect(client.calls.map(call => call._)).not.toContain("sendMessage");
});

test("marks coverage as partial when another unread conversation cannot provide history", async () => {
  const { room, client } = await privateFixture();
  client.archive.push({ ...client.chat, id: 22, title: "Unavailable conversation" });
  await room.route("POST", "/sign-in", emptyBody);
  client.auth("Ready");
  client.emit("update", { _: "updateConnectionState", state: { _: "connectionStateReady" } });

  expect((await snapshot(room)).unread).toMatchObject({ status: "partial", messages: [{ text: "First message" }] });
});

test("keeps TDLib mention and nested formatting offsets after emoji and omits a protected message's formatting", async () => {
  const { room, client } = await privateFixture();
  const caption = { text: "🎧 @Avery **literal**", entities: [
    { offset: 3, length: 6, type: { _: "textEntityTypeMentionName", user_id: 42 } },
    { offset: 4, length: 5, type: { _: "textEntityTypeItalic" } },
    { offset: 10, length: 11, type: { _: "textEntityTypeSpoiler" } }
  ] };
  client.history = [
    synthetic(2, "", { content: { _: "messageText", text: caption } }),
    synthetic(1, "", { content: { _: "messageText", text: caption }, can_be_saved: false })
  ];
  client.chat.last_message = client.history[0];
  await room.route("POST", "/sign-in", emptyBody);
  client.auth("Ready");
  const [unread] = (await snapshot(room)).unread!.messages;
  expect(unread).toMatchObject({ text: caption.text, mention: true, formatting: [
    { start: 3, end: 9, style: "mention" }, { start: 4, end: 9, style: "italic" }, { start: 10, end: 21, style: "spoiler" }
  ] });
  const history = await room.route("GET", "/chats/21", emptyBody) as TelegramChatHistory;
  expect(history.messages[1]).toMatchObject({ text: "Protected message" });
  expect(history.messages[1]).not.toHaveProperty("formatting");
});

test("uses the TDLib account ID when the profile is unavailable and keeps unconfirmed senders visible", async () => {
  const { room, client } = await privateFixture();
  client.profile = false;
  client.history = [
    synthetic(4, "Confirmed outgoing", { is_outgoing: true }),
    synthetic(3, "Account sender", { sender_id: { _: "messageSenderUser", user_id: 42 } }),
    synthetic(2, "Other sender", { is_outgoing: undefined, contains_unread_mention: true })
  ];
  client.chat.last_message = client.history[0];
  await room.route("POST", "/sign-in", emptyBody);
  client.auth("Ready");
  expect((await snapshot(room)).unread).toMatchObject({ status: "partial", messages: [
    { text: "Account sender" }, { text: "Other sender", mention: true }
  ] });
  client.optionId = "42";
  expect((await snapshot(room)).unread?.messages).toMatchObject([{ text: "Other sender", mention: true }]);
});

test("downloads Telegram voice only on demand and rechecks message and directory protection", async () => {
  const { room, client, privateRoot } = await privateFixture();
  const bytes = Buffer.from("4f6767530000000000000000000000004f70757348656164", "hex");
  const file = { id: 331, size: bytes.length };
  client.history = [synthetic(2, "", { contains_unread_mention: true, content: { _: "messageVoiceNote", caption: { text: "Voice caption" },
    voice_note: { voice: file, duration: 7 } } }), synthetic(1, "", { can_be_saved: false,
    content: { _: "messageAudio", audio: { title: "Protected audio", audio: file, duration: 7 } } })];
  client.chat.last_message = client.history[0];
  await room.route("POST", "/sign-in", emptyBody);
  client.auth("Ready");
  const feed = await snapshot(room);
  expect(feed.unread?.messages).toMatchObject([{ text: "Voice caption", mention: true, audio: { name: "Voice message", duration: 7 } }]);
  expect(client.calls.map(call => call._)).not.toContain("downloadFile");
  const id = feed.unread!.messages[0].audio!.id;
  client.audioPath = join(privateRoot, "telegram", "voice.ogg");
  await writeFile(client.audioPath, bytes, { mode: 0o600 });
  await expect(room.route("GET", `/audio/${id}`, emptyBody)).resolves.toEqual({ mimeType: "audio/ogg", bytes });

  client.audioPath = join(privateRoot, "outside.ogg");
  await writeFile(client.audioPath, bytes, { mode: 0o600 });
  await expect(room.route("GET", `/audio/${id}`, emptyBody)).rejects.toMatchObject({ status: 422 });
  client.chat.has_protected_content = true;
  await expect(room.route("GET", `/audio/${id}`, emptyBody)).rejects.toMatchObject({ status: 404 });
});

test("scans short history pages and skips the repeated boundary when locating unread messages", async () => {
  const { room, client } = await privateFixture();
  client.historyPageSize = 2;
  client.chat.last_read_inbox_message_id = 4;
  client.history = [synthetic(7, "Newest unread"), synthetic(6, "Outgoing", { is_outgoing: true }), synthetic(5, "Older unread"), synthetic(4, "Read")];
  client.chat.last_message = client.history[0];
  await room.route("POST", "/sign-in", emptyBody);
  client.auth("Ready");
  client.emit("update", { _: "updateConnectionState", state: { _: "connectionStateReady" } });

  expect((await snapshot(room)).unread?.messages).toMatchObject([{ text: "Newest unread" }, { text: "Older unread" }]);
});

test("keeps Telegram unavailable without project registration and resumes only a dedicated connected session", async () => {
  const missing = new TelegramRoom();
  expect(await snapshot(missing)).toMatchObject({ status: "unavailable", chats: [] });
  await expect(missing.route("POST", "/sign-in", emptyBody)).rejects.toMatchObject({ status: 409 });
  const initial = await privateFixture();
  await initial.room.route("POST", "/sign-in", emptyBody);
  initial.client.auth("Ready");
  await initial.room.close();
  const resumed = new TelegramFixture();
  const restarted = new TelegramRoom({ registration: privateStore(registeredProject), privateRoot: initial.privateRoot,
    createClient: async () => resumed as unknown as TelegramClient });
  cleanups.push(() => restarted.close());

  expect(await snapshot(restarted)).toMatchObject({ status: "connecting" });
  resumed.auth("Ready");
  expect(await snapshot(restarted)).toMatchObject({ status: "connected", account: "Sample Account" });
});

test("saves a registration without returning its credentials and reads it after a restart", async () => {
  const privateRoot = await mkdtemp(join(tmpdir(), "agent-control-tg-"));
  cleanups.push(() => rm(privateRoot, { recursive: true, force: true }));
  const registration = privateStore();
  const room = new TelegramRoom({ registration, privateRoot });
  cleanups.push(() => room.close());
  expect(await snapshot(room)).toMatchObject({ status: "setup" });
  await expect(room.route("POST", "/registration", async () => ({ ...registeredProject, apiHash: "invalid" }))).rejects.toMatchObject({ status: 400 });
  expect(await registration.read()).toBeUndefined();
  expect(await room.route("POST", "/registration", async () => registeredProject)).toEqual({ status: "disconnected" });
  expect(await registration.read()).toEqual(registeredProject);
  expect(await snapshot(room)).not.toHaveProperty("apiHash");
  await room.close();

  const restarted = new TelegramRoom({ registration, privateRoot });
  cleanups.push(() => restarted.close());
  expect(await snapshot(restarted)).toMatchObject({ status: "disconnected" });
  expect(await restarted.route("DELETE", "/registration", emptyBody)).toEqual({ status: "setup" });
  expect(await registration.read()).toBeUndefined();
});
