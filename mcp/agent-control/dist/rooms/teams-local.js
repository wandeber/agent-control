import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { embedImages, fields, latest, list, MAX_IMAGE_BYTES, messageContent, queueImages, queueTeamsAudio, rasterImage, roomMessage, roomMessageId, string, teamsChatUnread, TEAMS_CHAT_LIMIT, TEAMS_FEED_SIZE, TEAMS_MENTION_LIMIT } from "./teams-content.js";
import { MAX_ROOM_AUDIO_BYTES, roomAudioData } from "./room-audio.js";
const config = z.object({
    version: z.literal(1),
    connections: z.array(z.object({
        id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/),
        label: z.string().trim().min(1).max(100),
        command: z.string().min(1).refine(isAbsolute),
        args: z.array(z.string().max(4096)).max(32).default([]),
        accountHome: z.string().refine(isAbsolute).optional()
    }).strict()).max(12)
}).strict().refine(value => new Set(value.connections.map(connection => connection.id)).size === value.connections.length);
// v0.8.0 read-only catalog. Require a read-only server and invoke only the named read operations below.
const readOnlyTools = new Set(["auth_status", "get_current_user", "search_users", "get_user", "list_teams", "list_channels",
    "get_channel_messages", "get_channel_message_replies", "list_team_members", "search_users_for_mentions",
    "download_message_hosted_content", "download_chat_hosted_content", "list_chats", "get_chat_messages", "search_messages", "get_my_mentions"]);
const timeout = { timeout: 8_000 };
const maxBase64Length = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
const maxToolResultLength = maxBase64Length + 64_000;
const maxAudioBase64Length = Math.ceil(MAX_ROOM_AUDIO_BYTES / 3) * 4;
// The compatible MCP interpolates these IDs into its Graph paths.
function safeId(value) { return /^[a-z0-9][a-z0-9_.:@=+;-]{0,1023}$/i.test(value); }
function rawHtml(value) { return /<(?:p|div|br|span|img|audio|source|attachment|blockquote|pre|code|at|a|b|strong|em|i|u|s|del|strike|li|ul|ol|table|h[1-6])(?:\s|\/?>)/i.test(value); }
export function readTeamsSources(configPath) {
    try {
        const stat = statSync(configPath);
        if (!stat.isFile() || stat.size > 64_000)
            throw new Error("Invalid configuration");
        const { connections } = config.parse(JSON.parse(readFileSync(configPath, "utf8")));
        return { local: { status: connections.length ? "configured" : "missing", configPath }, sources: connections };
    }
    catch (error) {
        return { local: { status: error.code === "ENOENT" ? "missing" : "invalid", configPath }, sources: [] };
    }
}
class LocalTeamsError extends Error {
}
async function withLocalTeams(source, signal, read) {
    if ([source.command, ...source.args].some(value => /(?:^|[\\/])run-teams-mcp\.sh$/.test(value))) {
        throw new LocalTeamsError("Use a dedicated read-only MCP command. The Codex launcher replaces a shared Docker container.");
    }
    const client = new Client({ name: "Agent Control Teams", version: "1.0.0" });
    const transport = new StdioClientTransport({ command: source.command, args: source.args, stderr: "ignore",
        env: { TEAMS_MCP_READ_ONLY: "true", ...(source.accountHome ? { HOME: source.accountHome, USERPROFILE: source.accountHome } : {}) } });
    const request = { ...timeout, signal };
    const call = async (name, args = {}, options = request, maxLength = maxToolResultLength) => {
        const result = await client.callTool({ name, arguments: args }, undefined, options);
        const text = "content" in result && Array.isArray(result.content)
            ? result.content.find(item => item.type === "text")?.text : undefined;
        if (result.isError || typeof text !== "string" || text.startsWith("❌") || text.length > maxLength)
            throw new Error("Unusable Teams MCP result");
        return text;
    };
    const json = async (name, args, options = request, maxLength) => {
        const text = await call(name, args, options, maxLength);
        if (["No chats found.", "No messages found in this chat with the specified filters.", "No recent mentions found.", "No channels found in this team.",
            "No messages found matching your search criteria."].includes(text))
            return null;
        return JSON.parse(text);
    };
    try {
        await client.connect(transport, request);
        const catalog = await client.listTools(undefined, request);
        const names = new Set(catalog.tools.map(tool => tool.name));
        if (catalog.nextCursor || [...names].some(name => !readOnlyTools.has(name)) ||
            !["auth_status", "list_chats", "get_chat_messages", "get_my_mentions"].every(name => names.has(name))) {
            throw new LocalTeamsError("This source does not expose a compatible read-only Teams MCP catalog.");
        }
        const profile = await call("auth_status").catch(() => undefined);
        if (!profile?.startsWith("✅ Authenticated as ")) {
            throw new LocalTeamsError("The source could not verify an existing Teams authorization.");
        }
        return await read({ names, profile, json });
    }
    finally {
        await client.close().catch(() => undefined);
    }
}
function senderId(message) {
    return string(message.fromUserId) || string(fields(fields(message.from).user).id);
}
function localAudio(source, expected, tool, ids, hostedContentId, signal) {
    return withLocalTeams(source, signal, async ({ json, names, profile }) => {
        if (!names.has(tool))
            return;
        if (expected.userId ? fields(await json("get_current_user")).id !== expected.userId : profile !== expected.profile)
            return;
        const result = await json(tool, { ...ids, hostedContentId }, { timeout: 15_000, signal }, maxAudioBase64Length + 64_000);
        const data = string(list(fields(result).contents).find(item => item.id === hostedContentId)?.base64Data);
        if (data && data.length <= maxAudioBase64Length)
            return roomAudioData(Buffer.from(data, "base64"));
    });
}
export async function readLocalTeams(source, signal, audio = new Map()) {
    const connection = { id: `local:${source.id}`, mode: "local", label: source.label, status: "ready", messages: [], mentions: [] };
    try {
        return await withLocalTeams(source, signal, async ({ names, profile, json }) => {
            const request = { ...timeout, signal };
            const label = /\(([a-z0-9._%+!-]+@[a-z0-9.-]+)\)\s*$/i.exec(profile)?.[1];
            const email = (value) => typeof value === "string" && value.length <= 256 && /^[a-z0-9._%+!-]+@[a-z0-9.-]+$/i.test(value) ? value : undefined;
            const profileResult = names.has("get_current_user") ? json("get_current_user").catch(() => undefined) : undefined;
            const partial = () => { connection.status = "partial"; connection.detail = "Some recent messages or mentions could not be read."; };
            const chatsResult = json("list_chats").catch(() => { partial(); return null; });
            const mentionsResult = json("get_my_mentions", { hours: 168, size: TEAMS_MENTION_LIMIT, contentFormat: "raw" })
                .catch(() => { partial(); return null; });
            const chats = list(await chatsResult).filter(chat => typeof chat.id === "string").slice(0, TEAMS_CHAT_LIMIT);
            const identity = fields(await profileResult);
            const userId = string(identity.id) || undefined;
            const address = email(identity.userPrincipalName) ?? email(identity.mail) ?? email(label);
            if (address)
                connection.accountLabel = address;
            const conversations = new Map(chats.map(chat => [String(chat.id), chat]));
            const previews = new Map();
            const directSenders = new Map();
            const registerContent = (item, content, tool, ids) => {
                queueImages(previews, item, content.hosted, (hosted, deadline) => localImage(tool, ids, hosted, deadline));
                const supported = names.has(tool) && Object.values(ids).every(safeId) ? content.audio.filter(clip => clip.id) : [];
                queueTeamsAudio(audio, connection.id, item, supported, (clip, deadline) => localAudio(source, { profile, userId }, tool, ids, clip.id, deadline));
                for (const clip of content.audio)
                    if (!supported.includes(clip))
                        (item.attachments ??= []).push({ kind: "file", name: clip.name });
            };
            const localImage = async (tool, ids, hostedContentId, deadline) => {
                if (!names.has(tool) || !Object.values(ids).every(safeId))
                    return;
                try {
                    const result = await json(tool, { ...ids, hostedContentId }, { ...request, signal: AbortSignal.any([signal, deadline]) });
                    const data = string(list(fields(result).contents).find(item => item.id === hostedContentId)?.base64Data);
                    if (data && data.length <= maxBase64Length)
                        return rasterImage(Buffer.from(data, "base64"));
                }
                catch { /* Leave the image placeholder if the connector cannot serve it. */ }
            };
            const messageResults = await Promise.all(chats.map(async (chat) => {
                const chatId = String(chat.id);
                if (!safeId(chatId)) {
                    partial();
                    return [];
                }
                try {
                    const result = await json("get_chat_messages", { chatId, limit: TEAMS_FEED_SIZE, contentFormat: "raw" });
                    return list(fields(result).messages).flatMap(message => {
                        const raw = string(message.content) ?? "";
                        const content = messageContent(raw, rawHtml(raw), message.attachments);
                        const id = string(message.id);
                        const item = roomMessage(connection.id, chatId, { id, createdAt: string(message.createdDateTime),
                            author: string(message.from) || string(fields(fields(message.from).user).displayName),
                            conversation: { name: localChatLabel(chat), kind: "chat" }, ...content,
                            mention: !!userId && list(message.mentions).some(mention => fields(fields(mention.mentioned).user).id === userId),
                            unread: teamsChatUnread(chat.viewpoint, message.createdDateTime) });
                        if (item && id) {
                            const sender = senderId(message);
                            if (sender)
                                directSenders.set(item.id, sender);
                            registerContent(item, content, "download_chat_hosted_content", { chatId, messageId: id });
                        }
                        return item ? [item] : [];
                    });
                }
                catch {
                    partial();
                    return [];
                }
            }));
            connection.messages = latest(messageResults.flat());
            const full = new Map(connection.messages.map(message => [message.id, message]));
            const channelLists = new Map();
            const mentions = await Promise.all(list(fields(await mentionsResult).mentions).slice(0, TEAMS_MENTION_LIMIT).map(async (message) => {
                const chatId = string(message.chatId);
                const channelId = string(message.channelId);
                const teamId = string(message.teamId);
                const id = string(message.id);
                const conversationId = chatId ?? channelId;
                if (!conversationId || !id)
                    return;
                const chat = chatId ? conversations.get(chatId) : undefined;
                let channelName;
                if (!chatId && teamId && safeId(teamId) && names.has("list_channels")) {
                    const channels = channelLists.get(teamId) ?? json("list_channels", { teamId }).catch(() => null);
                    channelLists.set(teamId, channels);
                    channelName = string(list(await channels).find(channel => channel.id === channelId)?.displayName);
                }
                const raw = string(message.content) ?? "";
                const excerpt = !raw && !!string(message.summary);
                const content = messageContent(raw || string(message.summary) || "", excerpt || rawHtml(raw), message.attachments);
                const item = roomMessage(connection.id, conversationId, { id, createdAt: string(message.createdDateTime),
                    author: string(message.from), conversation: { name: chatId ? localChatLabel(chat) : channelName ?? "Teams channel", kind: chatId ? "chat" : "channel" },
                    ...content, excerpt: excerpt || undefined, mention: true, unread: teamsChatUnread(chat?.viewpoint, message.createdDateTime) });
                if (!item)
                    return;
                const sender = senderId(message);
                if (sender && !directSenders.has(item.id))
                    directSenders.set(item.id, sender);
                const chatMessage = full.get(item.id);
                if (chatMessage) {
                    chatMessage.mention = true;
                    return chatMessage;
                }
                if (chatId)
                    registerContent(item, content, "download_chat_hosted_content", { chatId, messageId: id });
                else if (teamId && channelId)
                    registerContent(item, content, "download_message_hosted_content", { teamId, channelId, messageId: id });
                return item;
            }));
            connection.mentions = latest(mentions.filter((message) => message !== undefined), TEAMS_MENTION_LIMIT);
            const feed = [...connection.mentions, ...connection.messages];
            const unclassified = feed.filter(message => message.unread === null);
            const classify = async () => {
                // The stock connector omits the chat viewpoint. Search can classify a returned hit,
                // while absence from the bounded, eventually consistent result cannot classify a message.
                const search = (query) => names.has("search_messages") ? json("search_messages", { query, size: TEAMS_FEED_SIZE,
                    enableTopResults: false, contentFormat: "markdown" }).catch(() => undefined) : undefined;
                const [read, unread, own] = await Promise.all([unclassified.length ? search("IsRead:true") : undefined,
                    unclassified.length ? search("IsRead:false") : undefined,
                    userId && address && feed.some(message => !directSenders.has(message.id)) ? search(`from:${address}`) : undefined]);
                const readIds = searchMessageIds(connection.id, read);
                const unreadIds = searchMessageIds(connection.id, unread);
                for (const message of unclassified) {
                    const foundRead = readIds.has(message.id);
                    const foundUnread = unreadIds.has(message.id);
                    if (foundRead !== foundUnread)
                        message.unread = foundUnread;
                }
                if (!userId)
                    return;
                const senders = new Map();
                for (const result of [read, unread, own])
                    for (const hit of list(fields(result).results).slice(0, TEAMS_FEED_SIZE)) {
                        const key = searchMessageKey(connection.id, hit);
                        const sender = senderId(hit);
                        if (!key || !sender)
                            continue;
                        const matches = senders.get(key) ?? new Set();
                        matches.add(sender);
                        senders.set(key, matches);
                    }
                for (const item of feed) {
                    const direct = directSenders.get(item.id);
                    const indexed = senders.get(item.id);
                    if (direct ? direct === userId : indexed?.size === 1 && indexed.has(userId)) {
                        item.fromSelf = true;
                        item.unread = null;
                    }
                }
            };
            await Promise.all([embedImages(feed, previews), classify()]);
            return connection;
        });
    }
    catch (error) {
        return { ...connection, status: "unavailable", detail: error instanceof LocalTeamsError ? error.message : "Could not reach the configured Teams MCP source." };
    }
}
function searchMessageIds(connectionId, result) {
    return new Set(list(fields(result).results).slice(0, TEAMS_FEED_SIZE).map(hit => searchMessageKey(connectionId, hit))
        .filter((id) => !!id));
}
function searchMessageKey(connectionId, hit) {
    const conversationId = string(hit.chatId) ?? string(hit.channelId);
    const id = string(hit.id);
    return conversationId && id ? roomMessageId(connectionId, conversationId, id) : undefined;
}
function localChatLabel(chat) {
    return (chat?.topic === "No topic" ? undefined : string(chat?.topic)) || (chat?.members === "No members" ? undefined : string(chat?.members)) || "Teams chat";
}
