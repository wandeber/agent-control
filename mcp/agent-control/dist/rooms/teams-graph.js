import { embedImages, fields, isHostedContentId, latest, list, MAX_IMAGE_BYTES, messageContent, queueImages, queueTeamsAudio, rasterImage, roomMessage, string, teamsChatUnread, TEAMS_CHAT_LIMIT, TEAMS_FEED_SIZE, TEAMS_MENTION_LIMIT } from "./teams-content.js";
import { readRoomAudioResponse } from "./room-audio.js";
import { GRAPH, MicrosoftSession, MicrosoftError as TeamsProviderError } from "./microsoft-accounts.js";
export { TeamsProviderError };
export class TeamsGraph extends MicrosoftSession {
    async read(account, audio = new Map()) {
        const result = { id: `provider:${account.id}`, label: account.label, mode: "provider", status: "ready", messages: [], mentions: [] };
        try {
            const token = await this.token(account);
            const previews = new Map();
            const chats = list((await this.graph(token, `/me/chats?$top=${TEAMS_CHAT_LIMIT}&$orderby=lastMessagePreview/createdDateTime%20desc&$expand=members`)).value)
                .filter(chat => fields(chat.viewpoint).isHidden !== true && typeof chat.id === "string");
            const byChat = new Map(chats.map(chat => [String(chat.id), chat]));
            const partial = () => { result.status = "partial"; result.detail = "Some recent messages or mentions could not be read."; };
            const mentionSearch = this.searchMentionHits(token).catch(() => { partial(); return []; });
            const chatMessages = await Promise.all(chats.map(async (chat) => {
                try {
                    return await this.chatMessages(token, result.id, chat, account, previews, audio);
                }
                catch {
                    partial();
                    return [];
                }
            }));
            result.messages = latest(chatMessages.flat());
            const chatsByMessage = new Map(result.messages.map(message => [message.id, message]));
            const mentions = await Promise.all((await mentionSearch).map(hit => this.readMention(token, result.id, account, byChat, chatsByMessage, previews, audio, hit)));
            result.mentions = latest([...mentions.flatMap(message => message ? [message] : []),
                ...result.messages.filter(message => message.mention)], TEAMS_MENTION_LIMIT);
            await embedImages([...result.mentions, ...result.messages], previews);
            return result;
        }
        catch (error) {
            if (error instanceof TeamsProviderError && error.status === 401)
                return { ...result, status: "reauthorize", detail: "Microsoft requires authorization again for this connection." };
            return { ...result, status: "unavailable", detail: error instanceof TeamsProviderError && error.status === 403
                    ? "Microsoft Graph denied Teams access for this account. Check delegated permissions and tenant policy."
                    : "Microsoft Teams could not be reached for this account." };
        }
    }
    async chatMessages(token, connectionId, chat, account, previews, audio) {
        const chatId = String(chat.id);
        const name = graphChatName(chat, account.userId);
        const chatPath = `/chats/${encodeURIComponent(chatId)}/messages`;
        const { value } = await this.graph(token, `${chatPath}?$top=${TEAMS_FEED_SIZE}&$orderby=createdDateTime%20desc`);
        return list(value).flatMap(message => {
            if (message.deletedDateTime || (message.messageType && message.messageType !== "message"))
                return [];
            const mention = !!account.userId && list(message.mentions).some(item => fields(fields(item.mentioned).user).id === account.userId);
            const id = string(message.id);
            if (!id)
                return [];
            const item = this.message(token, connectionId, chatId, { name, kind: "chat" }, message, `${chatPath}/${encodeURIComponent(id)}`, previews, audio, mention, account, chat.viewpoint);
            return item ? [item] : [];
        });
    }
    message(token, connectionId, conversationId, conversation, message, messagePath, previews, audio, mention, account, viewpoint, summary) {
        const body = fields(message.body);
        const raw = string(body.content);
        const excerpt = !raw && !!summary;
        const content = messageContent(raw || summary || "", excerpt || string(body.contentType)?.toLowerCase() === "html", message.attachments);
        const sender = fields(message.from);
        const author = fields(sender.user);
        const fromSelf = !!account.userId && author.id === account.userId;
        const createdAt = string(message.createdDateTime);
        const item = roomMessage(connectionId, conversationId, { id: string(message.id), createdAt,
            author: string(author.displayName) || string(fields(sender.application).displayName) || string(fields(sender.emailAddress).name),
            conversation, ...content, excerpt: excerpt || undefined, mention, fromSelf,
            unread: fromSelf ? null : teamsChatUnread(viewpoint, createdAt) });
        if (item && messagePath) {
            const hostedPath = (id) => `${messagePath}/hostedContents/${encodeURIComponent(id)}/$value`;
            queueImages(previews, item, content.hosted, (id, deadline) => this.image(token, hostedPath(id), deadline));
            queueTeamsAudio(audio, connectionId, item, content.audio, (clip, signal) => this.audio(account, messagePath, clip, signal));
        }
        else if (item) {
            for (const clip of content.audio)
                (item.attachments ??= []).push({ kind: "file", name: clip.name });
        }
        return item;
    }
    async searchMentionHits(token) {
        const since = new Date(this.now() - 7 * 86400_000).toISOString().slice(0, 10);
        const search = await this.graph(token, "/search/query", { requests: [{ entityTypes: ["chatMessage"],
                    query: { queryString: `IsMentioned:true sent>=${since}` }, from: 0, size: TEAMS_MENTION_LIMIT, enableTopResults: false }] });
        return list(search.value).flatMap(group => list(group.hitsContainers)).flatMap(container => list(container.hits)).slice(0, TEAMS_MENTION_LIMIT);
    }
    async readMention(token, connectionId, account, byChat, existing, previews, audio, hit) {
        const found = fields(hit.resource);
        const chatId = string(found.chatId);
        const channel = fields(found.channelIdentity);
        const conversationId = chatId ?? string(channel.channelId);
        const id = string(found.id);
        if (!conversationId || !id)
            return;
        const chat = chatId ? byChat.get(chatId) : undefined;
        const conversation = chatId ? { name: chat ? graphChatName(chat, account.userId) : "Teams chat", kind: "chat" }
            : { name: "Teams channel", kind: "channel" };
        const previousId = roomMessage(connectionId, conversationId, { id, createdAt: string(found.createdDateTime), conversation, text: "" })?.id;
        const previous = previousId && existing.get(previousId);
        if (previous) {
            previous.mention = true;
            if (account.userId && fields(fields(found.from).user).id === account.userId) {
                previous.fromSelf = true;
                previous.unread = null;
            }
            return previous;
        }
        const teamId = string(channel.teamId);
        const replyTo = string(found.replyToId);
        const path = chatId ? `/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(id)}` : teamId
            ? `/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(conversationId)}/messages/${replyTo
                ? `${encodeURIComponent(replyTo)}/replies/` : ""}${encodeURIComponent(id)}` : undefined;
        // Search results can be excerpts. Fetch the complete message with the account's existing grant.
        const detail = path && await this.graph(token, path).catch(() => undefined);
        const fullMessage = detail && detail.id === id ? { ...detail, from: detail.from ?? found.from } : found;
        if (fullMessage.deletedDateTime)
            return;
        return this.message(token, connectionId, conversationId, conversation, fullMessage, path, previews, audio, true, account, chat?.viewpoint, string(hit.summary));
    }
    async audio(account, messagePath, clip, signal) {
        const current = this.store.readTeamsAccount(account.id);
        if (!current || current.userId !== account.userId)
            return;
        const token = await this.token(current);
        const path = `${GRAPH}${messagePath}/hostedContents`;
        const get = async (suffix = "") => {
            const response = await this.request(path + suffix, { signal: AbortSignal.any([this.requestSignal(), signal]),
                redirect: "error", headers: { Authorization: `Bearer ${token}` } });
            if (!response.ok) {
                await response.body?.cancel();
                if (response.status === 401 || response.status === 403) {
                    throw new TeamsProviderError("Microsoft did not grant access to this audio.", response.status);
                }
                return;
            }
            return response;
        };
        const load = async (id) => {
            const response = await get(`/${encodeURIComponent(id)}/$value`);
            if (response)
                return readRoomAudioResponse(response);
        };
        if (clip.id) {
            const data = await load(clip.id);
            if (data || !clip.discover)
                return data;
        }
        const listing = await get();
        if (!listing)
            return;
        const candidates = list(fields(await listing.json()).value);
        const typed = candidates.filter(item => /^audio\//i.test(string(item.contentType) ?? ""));
        // When Graph supplies no audio MIME, a single hosted asset can be verified by its bytes.
        const fallback = candidates.length === 1 && !candidates[0].contentType ? candidates : [];
        const choices = typed.length ? typed : fallback;
        for (const item of choices.slice(0, 3)) {
            if (!isHostedContentId(item.id) || item.id === clip.id)
                continue;
            const data = await load(item.id);
            if (data)
                return data;
        }
    }
    async image(token, path, deadline) {
        try {
            const response = await this.request(`${GRAPH}${path}`, { signal: AbortSignal.any([this.requestSignal(), deadline]), redirect: "error",
                headers: { Authorization: `Bearer ${token}` } });
            if (!response.body)
                return;
            if (!response.ok || Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) {
                await response.body.cancel();
                return;
            }
            const reader = response.body.getReader();
            const parts = [];
            let size = 0;
            for (;;) {
                const { done, value } = await reader.read();
                if (done)
                    return rasterImage(Buffer.concat(parts));
                size += value.byteLength;
                if (size > MAX_IMAGE_BYTES) {
                    await reader.cancel();
                    return;
                }
                parts.push(Buffer.from(value));
            }
        }
        catch { /* The message stays available if its optional image cannot be served. */ }
    }
}
function graphChatName(chat, userId) {
    const members = list(chat.members).filter(member => member.userId !== userId).flatMap(member => string(member.displayName) ?? []);
    return string(chat.topic) || members.join(", ") || (chat.chatType === "meeting" ? "Teams meeting" : "Teams chat");
}
