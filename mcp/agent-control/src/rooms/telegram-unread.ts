import { createHash } from "node:crypto";
import type { chat, message } from "tdlib-types";
import { telegramAuthors, telegramFromSelf, telegramMessage } from "./telegram-content.js";
import type { TelegramClient } from "./telegram-native.js";
import type { TelegramUnreadSnapshot } from "./telegram-types.js";
import type { RoomAudio } from "./types.js";

const PAGE_SIZE = 40;
const MAX_PAGES = 3;
const MAX_MESSAGES = 120;
const READ_CONCURRENCY = 6;
const HISTORY_TTL = 15 * 60 * 1000;
const RETRY_DELAY = 30_000;

interface ChatUnread {
  messages: message[];
  partial: boolean;
}

interface CachedUnread {
  key: string;
  result: Promise<ChatUnread>;
  expires: number;
}

export class TelegramUnreadFeed {
  private readonly cache = new Map<number, CachedUnread>();

  invalidate(chatId?: number) {
    if (chatId === undefined) this.cache.clear();
    else this.cache.delete(chatId);
  }

  async read(client: TelegramClient, accountId: number | undefined, session: string, chats: chat[], partial: boolean, syncing: boolean,
    rememberAudio: (message: message) => RoomAudio | undefined): Promise<TelegramUnreadSnapshot> {
    const candidates = chats.filter(chat => chat.type._ !== "chatTypeSecret" && !chat.has_protected_content && chat.unread_count > 0);
    const ids = new Set(candidates.map(chat => chat.id));
    for (const id of this.cache.keys()) if (!ids.has(id)) this.cache.delete(id);

    const scanned = [];
    for (let index = 0; index < candidates.length; index += READ_CONCURRENCY) {
      const batch = candidates.slice(index, index + READ_CONCURRENCY).map(async chat => {
        const entry = this.history(client, chat, syncing, accountId);
        return { chat, entry, history: await entry.result };
      });
      scanned.push(...await Promise.all(batch));
    }
    const available = scanned.flatMap(entry => entry.history.messages.map(message => ({ ...entry, message })));
    available.sort((a, b) => b.message.date - a.message.date || b.message.id - a.message.id || b.chat.id - a.chat.id);
    const visible = available.slice(0, MAX_MESSAGES);
    const authors = await telegramAuthors(client, visible.map(entry => entry.message));
    const senderChats = new Map(chats.map(chat => [chat.id, chat.title]));
    const unknownSenders = new Set(visible.flatMap(({ message }) => (
      message.sender_id._ === "messageSenderChat" && !senderChats.has(message.sender_id.chat_id) ? [message.sender_id.chat_id] : []
    )));
    await Promise.all([...unknownSenders].map(async chat_id => {
      const sender = await client.invoke({ _: "getChat", chat_id }).catch(() => undefined);
      if (sender && sender.type._ !== "chatTypeSecret") senderChats.set(chat_id, sender.title);
    }));

    // Drop a scoped result if a TDLib read, deletion, or protection update superseded it mid-request.
    const anyIncomplete = scanned.some(({ chat, entry, history }) => history.partial || this.cache.get(chat.id) !== entry);
    const messages = visible.flatMap(({ chat, entry, message }) => {
      if (this.cache.get(chat.id) !== entry) return [];
      const item = telegramMessage(message, accountId, rememberAudio);
      if (!item) return [];
      const sender = message.sender_id;
      const author = item.author || (sender._ === "messageSenderUser" ? authors.get(sender.user_id) : senderChats.get(sender.chat_id));
      const id = createHash("sha256").update(`${accountId ?? session}/${chat.id}/${message.id}`).digest("hex");
      return [{ id, chatId: String(chat.id), chatTitle: chat.title || "Telegram chat", author: author || "Unknown author", at: item.at, text: item.text,
        ...(item.formatting ? { formatting: item.formatting } : {}),
        ...(item.mention ? { mention: item.mention } : {}), ...(item.audio ? { audio: item.audio } : {}) }];
    });
    return { status: syncing || partial || accountId === undefined || anyIncomplete || available.length > MAX_MESSAGES ? "partial" : "ready", messages };
  }

  private history(client: TelegramClient, chat: chat, onlyLocal: boolean, accountId?: number): CachedUnread {
    const key = `${chat.last_read_inbox_message_id}:${chat.last_message?.id}:${chat.unread_count}:${onlyLocal}:${accountId ?? "unknown"}`;
    const previous = this.cache.get(chat.id);
    if (previous?.key === key && previous.expires > Date.now()) return previous;

    const entry: CachedUnread = { key, expires: Infinity,
      result: readHistory(client, chat, onlyLocal, accountId).catch(() => ({ messages: [], partial: true })) };
    void entry.result.then(history => { entry.expires = Date.now() + (history.partial ? RETRY_DELAY : HISTORY_TTL); });
    this.cache.set(chat.id, entry);
    return entry;
  }
}

async function readHistory(client: TelegramClient, chat: chat, onlyLocal: boolean, accountId?: number): Promise<ChatUnread> {
  const watermark = chat.last_read_inbox_message_id;
  if (!Number.isSafeInteger(watermark) || watermark < 0 || chat.view_as_topics) return { messages: [], partial: true };
  if (chat.type._ === "chatTypeSupergroup") {
    const group = await client.invoke({ _: "getSupergroup", supergroup_id: chat.type.supergroup_id });
    if (group.is_forum || group.is_direct_messages_group) return { messages: [], partial: true };
  }

  const incoming = new Map<number, message>();
  let cursor = 0;
  let complete = false;
  for (let page = 0; page < MAX_PAGES && !complete; page++) {
    const history = await client.invoke({ _: "getChatHistory", chat_id: chat.id, from_message_id: cursor, offset: 0,
      limit: PAGE_SIZE, only_local: onlyLocal }).catch(() => undefined);
    if (!history) break;
    // TDLib may return fewer than requested and repeats the cursor at the start of the next page.
    const newer = history.messages.filter((item): item is message => !!item && item.chat_id === chat.id &&
      Number.isSafeInteger(item.id) && (!cursor || item.id < cursor));
    if (!newer.length) break;
    cursor = Math.min(...newer.map(item => item.id));
    for (const item of newer) {
      if (item.id <= watermark || telegramFromSelf(item, accountId)) continue;
      incoming.set(item.id, item);
    }
    complete = cursor <= watermark || incoming.size >= chat.unread_count;
  }

  // Provider state can change while TDLib retrieves a page from the network.
  const current = await client.invoke({ _: "getChat", chat_id: chat.id });
  const readThrough = current.last_read_inbox_message_id;
  if (current.id !== chat.id || current.type._ === "chatTypeSecret" || current.has_protected_content || current.view_as_topics ||
    !Number.isSafeInteger(readThrough) || readThrough < watermark) return { messages: [], partial: true };
  if (!current.unread_count) return { messages: [], partial: false };
  const pending = [...incoming.values()].filter(item => item.id > readThrough);
  const messages = pending.filter(item => item.date && !item.self_destruct_type && item.can_be_saved !== false);
  return { messages, partial: !complete || pending.length < current.unread_count };
}
