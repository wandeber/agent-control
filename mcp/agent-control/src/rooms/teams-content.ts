import { createHash } from "node:crypto";
import type { RoomAttachment, RoomImage, RoomMessage, RoomTextMark, RoomTextStyle } from "./types.js";
import type { RoomAudioLoader } from "./room-audio.js";
import { roomTextLink } from "./room-text.js";

export const TEAMS_CHAT_LIMIT = 5;
export const TEAMS_FEED_SIZE = 50;
export const TEAMS_MENTION_LIMIT = 5;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_EMBEDDED_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_IMAGE_REQUESTS = 16;
type HostedImage = { attachment: number; id: string };
type HostedAudio = { id?: string; name: string; discover?: true };
export type ImageLoaders = Map<string, { attachment: number; load: (signal: AbortSignal) => Promise<RoomImage | undefined> }[]>;
export type TeamsAudioLoader = { messageId: string; load: RoomAudioLoader };
export type TeamsAudioLoaders = Map<string, TeamsAudioLoader>;

export const fields = (value: unknown) => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
export const string = (value: unknown) => typeof value === "string" ? value : undefined;
export const list = (value: unknown) => Array.isArray(value) ? value.map(fields) : [];

export function teamsChatUnread(viewpoint: unknown, createdAt: unknown): boolean | null {
  const readAt = Date.parse(string(fields(viewpoint).lastMessageReadDateTime) ?? "");
  const sentAt = Date.parse(string(createdAt) ?? "");
  return Number.isFinite(readAt) && Number.isFinite(sentAt) ? sentAt > readAt : null;
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  hellip: "…", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", bull: "•" };

function decodeEntities(value: string) {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (whole, name: string) => {
    if (!name.startsWith("#")) return Object.hasOwn(entities, name.toLowerCase()) ? entities[name.toLowerCase()] : whole;
    const point = name[1].toLowerCase() === "x" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : whole;
  });
}

function attribute(tag: string, name: "src" | "itemid" | "itemtype" | "id" | "href" | "style") {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>"']+))`, "i").exec(tag);
  return match && decodeEntities(match[1] ?? match[2] ?? match[3]);
}

const inlineTags = new Map<string, RoomTextStyle>([
  ["at", "mention"], ["b", "bold"], ["strong", "bold"], ["i", "italic"], ["em", "italic"],
  ["u", "underline"], ["s", "strike"], ["strike", "strike"], ["del", "strike"],
  ["code", "code"], ["pre", "code"], ["blockquote", "quote"],
]);
const blockTags = new Set(["p", "div", "li", "blockquote", "pre", "tr", "h1", "h2", "h3", "h4", "h5", "h6"]);
const voidTags = new Set(["hr", "wbr", "col", "source", "input", "area", "embed", "link", "meta", "param", "track", "base"]);

function teamsHtmlText(html: string) {
  type Frame = { tag: string; start: number; styles: RoomTextStyle[]; href?: string };
  const opened: Frame[] = [];
  const lists: { tag: string; next: number }[] = [];
  const ranges: RoomTextMark[] = [];
  let text = "";

  function close(frame: Frame) {
    if (text.length <= frame.start) return;
    const range = { start: frame.start, end: text.length };
    for (const style of frame.styles) ranges.push({ ...range, style });
    if (frame.href) ranges.push({ ...range, style: "link", href: frame.href });
  }

  for (const token of html.matchAll(/<(\/?)([a-z][\w:-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+|</gi)) {
    const [raw, closing, name] = token;
    if (!name) { text += decodeEntities(raw); continue; }
    const tag = name.toLowerCase();
    if (closing) {
      for (let index = opened.length - 1; index >= 0; index--) {
        if (opened[index].tag !== tag) continue;
        opened.splice(index).forEach(close);
        break;
      }
      if (lists.at(-1)?.tag === tag) lists.pop();
      if (blockTags.has(tag)) text += "\n";
      if (tag === "td" || tag === "th") text += "\t";
      continue;
    }
    if (tag === "br") { text += "\n"; continue; }
    if (tag === "hr") { text += "\n"; continue; }
    if (voidTags.has(tag) || /\/\s*>$/.test(raw)) continue;
    if ((blockTags.has(tag) || tag === "ol" || tag === "ul") && text && !text.endsWith("\n")) text += "\n";
    if (tag === "li") {
      const current = lists.at(-1);
      text += current?.tag === "ol" ? `${current.next++}. ` : "• ";
    }
    if (tag === "ol" || tag === "ul") lists.push({ tag, next: 1 });
    const style = inlineTags.get(tag);
    const start = text.length;
    const styles = new Set<RoomTextStyle>();
    if (style) styles.add(style);
    const href = tag === "a" ? roomTextLink(attribute(raw, "href") ?? "") : undefined;
    const css = attribute(raw, "style");
    if (css) {
      if (/(?:^|;)\s*font-weight\s*:\s*(?:bold|[6-9]00)\s*(?:;|$)/i.test(css)) styles.add("bold");
      if (/(?:^|;)\s*font-style\s*:\s*(?:italic|oblique)\s*(?:;|$)/i.test(css)) styles.add("italic");
      const decoration = /(?:^|;)\s*text-decoration(?:-line)?\s*:\s*([^;]+)/i.exec(css)?.[1];
      if (decoration?.match(/\bunderline\b/i)) styles.add("underline");
      if (decoration?.match(/\bline-through\b/i)) styles.add("strike");
    }
    opened.push({ tag, start, styles: [...styles], href });
  }
  opened.forEach(close);
  const leading = text.length - text.trimStart().length;
  const trimmed = text.trim();
  const formatting = ranges.flatMap(mark => {
    const start = Math.max(0, mark.start - leading), end = Math.min(trimmed.length, mark.end - leading);
    return start < end ? [{ ...mark, start, end }] : [];
  });
  return { text: trimmed, ...(formatting.length ? { formatting } : {}) };
}

export function isHostedContentId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9_=-]{1,1024}$/i.test(value);
}

function hostedContentId(source: string | null | undefined) {
  if (source && (/^https:\/\/graph\.microsoft\.com\/v1\.0\//i.test(source)
    || /^(?:(?:\.\.?\/)|\/)?hostedContents\//i.test(source))) {
    const id = source.match(/(?:^|\/)hostedContents\/([a-z0-9_=-]{1,1024})\/\$value(?:$|\?)/i)?.[1];
    if (id) return id;
  }
}

function hostedTagId(tag: string) {
  const source = hostedContentId(attribute(tag, "src"));
  if (source) return source;
  // Some Teams messages carry an inline ID instead of a hosted-content URL.
  const item = attribute(tag, "itemid");
  return isHostedContentId(item) ? item : undefined;
}

export function messageContent(value: string, html: boolean, files?: unknown) {
  const attachments: RoomAttachment[] = [];
  const hosted: HostedImage[] = [];
  const audio: HostedAudio[] = [];
  const unavailableAudio: RoomAttachment[] = [];
  const fileIds = new Set<string>();
  for (const file of list(files)) {
    const id = string(file.id);
    if (id) fileIds.add(id);
    const audioCard = file.contentType === "application/vnd.microsoft.card.audio";
    const name = string(file.name)?.trim() || (audioCard ? "Audio message" : file.contentType === "messageReference" ? "Quoted message" : "Attachment");
    const audioId = (audioCard || /^audio\//i.test(string(file.contentType) ?? "") || /\.(?:ogg|opus|mp3|wav|m4a|aac|webm)$/i.test(name))
      ? hostedContentId(string(file.contentUrl)) : undefined;
    if (audioId) audio.push({ id: audioId, name: name.slice(0, 250) });
    else if (audioCard) audio.push({ name: name.slice(0, 250), discover: true });
    else attachments.push({ kind: "file", name: name.slice(0, 250) });
  }
  const body = !html ? { text: value.trim() } : teamsHtmlText(value
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<audio\b(?:[^>"']|"[^"]*"|'[^']*')*>(?:[^<]*(?:<source\b[^>]*>[^<]*)*<\/audio\s*>)?/gi, element => {
      const tags = element.match(/<(?:audio|source)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) ?? [];
      const id = tags.map(hostedTagId).find(Boolean);
      if (id) audio.push({ id, name: "Audio message" });
      else unavailableAudio.push({ kind: "file", name: "Audio message" });
      return "";
    })
    .replace(/<span\b(?:[^>"']|"[^"]*"|'[^']*')*>\s*<\/span\s*>/gi, element => {
      const id = attribute(element, "itemid");
      if (id && /^[a-f0-9]{32}$/i.test(id) && /^https?:\/\/schema\.skype\.com\/InputExtension$/i.test(attribute(element, "itemtype") ?? "")) {
        audio.push({ id, name: "Voice message", discover: true });
        return "";
      }
      return element;
    })
    .replace(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, tag => {
      const id = hostedTagId(tag);
      if (id) hosted.push({ id, attachment: attachments.length });
      attachments.push({ kind: "image" });
      return "";
    })
    .replace(/<attachment\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, tag => {
      const id = attribute(tag, "id");
      if (id ? !fileIds.has(id) : !attachments.length) {
        attachments.push({ kind: "file", name: "Attachment" });
        if (id) fileIds.add(id);
      }
      return "";
    }));
  attachments.push(...unavailableAudio);
  return { ...body, attachments: attachments.length ? attachments : undefined, hosted, audio };
}

export function queueTeamsAudio(queue: TeamsAudioLoaders, connectionId: string, message: RoomMessage, audio: HostedAudio[],
  fetch: (clip: HostedAudio, signal: AbortSignal) => ReturnType<RoomAudioLoader>) {
  for (const clip of new Map(audio.map(item => [item.id, item])).values()) {
    const audioId = roomMessageId(connectionId, message.id, clip.id ?? "hosted-audio");
    queue.set(audioId, { messageId: message.id, load: signal => fetch(clip, signal) });
    (message.attachments ??= []).push({ kind: "audio", audio: { id: audioId, name: clip.name } });
  }
}

export function queueImages(queue: ImageLoaders, message: RoomMessage, hosted: HostedImage[], fetch: (id: string, signal: AbortSignal) => Promise<RoomImage | undefined>) {
  if (!hosted.length) return;
  const loads = new Map<string, Promise<RoomImage | undefined>>();
  queue.set(message.id, hosted.map(({ attachment, id }) => ({
    attachment, load: (signal: AbortSignal) => {
      const existing = loads.get(id);
      if (existing) return existing;
      const request = fetch(id, signal);
      loads.set(id, request);
      return request;
    }
  })));
}

/** Embed previews for recent messages while bounding the bytes returned by a connection. */
export async function embedImages(messages: RoomMessage[], queue: ImageLoaders) {
  const previews = latest(messages, messages.length).flatMap(message => (queue.get(message.id) ?? [])
    .map(preview => ({ message, preview }))).slice(0, MAX_IMAGE_REQUESTS);
  let byteBudget = MAX_EMBEDDED_IMAGE_BYTES;
  const deadline = AbortSignal.timeout(6500);
  for (let first = 0; first < previews.length && byteBudget > 0 && !deadline.aborted; first += 4) {
    const batch = previews.slice(first, first + 4);
    const images = await Promise.all(batch.map(({ preview }) => preview.load(deadline)));
    for (const [index, image] of images.entries()) {
      if (!image) continue;
      const cost = Math.ceil(image.base64.length * 3 / 4);
      if (cost > byteBudget) continue;
      const { message, preview } = batch[index];
      message.attachments![preview.attachment] = { kind: "image", image };
      byteBudget -= cost;
    }
  }
}

export function rasterImage(bytes: Buffer): RoomImage | undefined {
  if (bytes.length < 12 || bytes.length > MAX_IMAGE_BYTES) return;
  let mimeType: RoomImage["mimeType"] | undefined;
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) mimeType = "image/png";
  else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) mimeType = "image/jpeg";
  else if (["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))) mimeType = "image/gif";
  else if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") mimeType = "image/webp";
  if (mimeType) return { mimeType, base64: bytes.toString("base64"), alt: "Image shared in Teams" };
}

export function roomMessage(connectionId: string, conversationId: string, input: {
  id?: string; createdAt?: string; author?: string; conversation: RoomMessage["conversation"]; text: string; formatting?: RoomTextMark[];
  mention?: boolean; unread?: boolean | null; fromSelf?: boolean; attachments?: RoomAttachment[]; audio?: HostedAudio[]; excerpt?: boolean;
}): RoomMessage | undefined {
  if (!input.id || !input.createdAt || !Number.isFinite(Date.parse(input.createdAt))) return;
  const id = roomMessageId(connectionId, conversationId, input.id);
  return { id, createdAt: input.createdAt, author: input.author?.slice(0, 250) || "Unknown author",
    conversation: { ...input.conversation, name: input.conversation.name.slice(0, 250) },
    text: input.text || (input.attachments?.length || input.audio?.length ? "" : "[No text]"),
    ...(input.formatting?.length ? { formatting: input.formatting } : {}),
    mention: input.mention === true, unread: input.unread ?? null, ...(input.fromSelf ? { fromSelf: true } : {}),
    attachments: input.attachments, excerpt: input.excerpt };
}

export function roomMessageId(connectionId: string, conversationId: string, messageId: string): string {
  return createHash("sha256").update(JSON.stringify([connectionId, conversationId, messageId])).digest("hex");
}

export function latest(messages: RoomMessage[], count = TEAMS_FEED_SIZE): RoomMessage[] {
  return [...new Map(messages.map(message => [message.id, message])).values()]
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt)).slice(0, count);
}
