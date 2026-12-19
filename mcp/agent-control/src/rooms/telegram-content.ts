import type { chat, formattedText, message, TextEntityType } from "tdlib-types";
import type { TelegramClient } from "./telegram-native.js";
import type { TelegramChat, TelegramMessage } from "./telegram-types.js";
import type { RoomAudio, RoomTextMark, RoomTextStyle } from "./types.js";
import { MAX_ROOM_AUDIO_BYTES } from "./room-audio.js";
import { roomTextLink } from "./room-text.js";

const entityStyles: Partial<Record<TextEntityType["_"], RoomTextStyle>> = {
  textEntityTypeBold: "bold", textEntityTypeItalic: "italic", textEntityTypeUnderline: "underline", textEntityTypeStrikethrough: "strike",
  textEntityTypeCode: "code", textEntityTypePre: "code", textEntityTypePreCode: "code", textEntityTypeBlockQuote: "quote",
  textEntityTypeExpandableBlockQuote: "quote", textEntityTypeMention: "mention", textEntityTypeMentionName: "mention", textEntityTypeSpoiler: "spoiler",
};

function telegramFormatting(formatted: formattedText, text: string): RoomTextMark[] {
  return (formatted.entities ?? []).flatMap<RoomTextMark>(({ offset: start, length, type }) => {
    const end = Math.min(start + length, text.length);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || end <= start) return [];
    const style = entityStyles[type._];
    if (style) return [{ start, end, style }];
    if (type._ !== "textEntityTypeTextUrl" && type._ !== "textEntityTypeUrl") return [];
    const url = type._ === "textEntityTypeTextUrl" ? type.url : formatted.text.slice(start, start + length);
    const href = roomTextLink(type._ === "textEntityTypeUrl" && !/^[a-z][a-z0-9+.-]*:/i.test(url) ? `https://${url}` : url);
    return href ? [{ start, end, style: "link", href }] : [];
  });
}

export function telegramChat(chat: chat): TelegramChat | undefined {
  if (chat.type._ === "chatTypeSecret") return;
  return { id: String(chat.id), title: chat.title || "Telegram chat", unread: chat.unread_count,
    protected: chat.has_protected_content,
    latest: chat.has_protected_content || !chat.last_message ? undefined : telegramMessage(chat.last_message) };
}

export function telegramFromSelf(message: message, accountId?: number) {
  return message.is_outgoing === true || (accountId !== undefined && message.sender_id._ === "messageSenderUser"
    && message.sender_id.user_id === accountId);
}

export function telegramAudio(message: message) {
  if (!message.date || message.self_destruct_type || message.can_be_saved === false) return;
  const { content } = message;
  const clip = content._ === "messageVoiceNote" ? { file: content.voice_note.voice, duration: content.voice_note.duration, name: "Voice message" }
    : content._ === "messageAudio" ? { file: content.audio.audio, duration: content.audio.duration,
      name: (content.audio.title || content.audio.file_name || "Audio").slice(0, 250) } : undefined;
  if (!clip || !Number.isSafeInteger(clip.file?.id) || clip.file.id <= 0 || clip.file.size > MAX_ROOM_AUDIO_BYTES) return;
  return clip;
}

export function telegramMessage(message: message, accountId?: number, rememberAudio?: (message: message) => RoomAudio | undefined): TelegramMessage | undefined {
  if (!message.date || message.self_destruct_type) return;
  const { content } = message;
  const formatted = content._ === "messageText" ? content.text : "caption" in content ? content.caption : undefined;
  const audio = rememberAudio?.(message);
  const body = message.can_be_saved === false ? "Protected message"
    : formatted?.text || (audio ? "" : mediaLabel(content._));
  const text = body.slice(0, 4096).replace(/[\uD800-\uDBFF]$/u, "");
  const formatting = message.can_be_saved !== false && formatted?.text ? telegramFormatting(formatted, text) : [];
  const mention = message.can_be_saved !== false && (message.contains_unread_mention === true || (accountId !== undefined &&
    formatted?.entities?.some(({ type }) => type._ === "textEntityTypeMentionName" && type.user_id === accountId)));
  return { id: String(message.id), at: new Date(message.date * 1000).toISOString(), text, outgoing: telegramFromSelf(message, accountId),
    ...(formatting.length ? { formatting } : {}),
    ...(mention ? { mention: true } : {}), ...(audio ? { audio } : {}),
    author: message.author_signature || undefined };
}

export async function telegramAuthors(client: TelegramClient, messages: message[]) {
  const ids = new Set<number>();
  for (const message of messages) {
    if (!message.is_outgoing && message.sender_id._ === "messageSenderUser") ids.add(message.sender_id.user_id);
  }
  const names = await Promise.all([...ids].map(async id => {
    const user = await client.invoke({ _: "getUser", user_id: id }).catch(() => undefined);
    return [id, user ? [user.first_name, user.last_name].filter(Boolean).join(" ") : undefined] as const;
  }));
  return new Map(names);
}

function mediaLabel(kind: string) {
  switch (kind) {
    case "messagePhoto": return "Photo";
    case "messageVideo": case "messageVideoNote": return "Video";
    case "messageVoiceNote": return "Voice message";
    case "messageAudio": return "Audio";
    case "messageDocument": return "File";
    case "messageSticker": return "Sticker";
    case "messagePoll": return "Poll";
    default: return "Telegram message";
  }
}
