import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { defaultControlHome } from "../core/paths.js";
import { resolveMailDestination } from "../office-mail-destination.js";
import { readLocalMailbox, LocalMailError, localMailSources } from "./mail-local.js";
export const MAIL_ROOM_ROUTE = "/api/control/rooms/mail";
const refreshIntervalMs = 15 * 60 * 1_000;
const maxBody = 40_000;
const maxMessages = 30;
const fields = "id,subject,bodyPreview,from,receivedDateTime,isRead";
const inbox = "/me/mailFolders/inbox/messages";
const prefer = { Prefer: 'outlook.body-content-type="text", IdType="ImmutableId"' };
export class MailRoomError extends Error {
    status;
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}
export class MailRoom {
    accounts;
    configPath;
    readLocal;
    localAvailable;
    abort = new AbortController();
    cache;
    inFlight;
    revision = 0;
    changeLocal = Promise.resolve();
    constructor(accounts, options = {}) {
        this.accounts = accounts;
        this.configPath = options.configPath ?? join(defaultControlHome(), "rooms", "mail.json");
        this.readLocal = options.readLocal ?? readLocalMailbox;
        this.localAvailable = options.localAvailable ?? process.platform === "darwin";
    }
    close() {
        this.abort.abort();
        this.cache = undefined;
    }
    async route(method, path, body) {
        if (method === "GET" && !path)
            return (await this.snapshot()).snapshot;
        if (method === "POST" && path === "/refresh") {
            this.cache = undefined;
            return (await this.snapshot()).snapshot;
        }
        const source = localMailSources.find(item => path === `/local/${item}`);
        if (source && (method === "POST" || method === "DELETE")) {
            if (!this.localAvailable)
                throw new MailRoomError("Local Mail connections require macOS.", 409);
            const action = this.changeLocal.then(() => this.setLocal(source, method === "POST"));
            this.changeLocal = action.catch(() => undefined);
            return action;
        }
        const message = /^\/messages\/([a-f0-9]{64})(?:\/body\/(\d{1,9}))?$/.exec(path);
        if (method === "GET" && message)
            return this.readMessage(message[1], Number(message[2] ?? 0));
        const result = await this.accounts.route("mail", method, path, body);
        if (result && ("disconnected" in result || "enabled" in result || ("status" in result && result.status === "connected")))
            this.invalidate();
        return result;
    }
    invalidate() {
        this.revision++;
        this.cache = undefined;
    }
    async resolveMessage(input) {
        return resolveMailDestination(input, (await this.snapshot()).snapshot);
    }
    async setLocal(source, enabled) {
        const current = await this.readConfig();
        if (enabled) {
            try {
                const response = await this.readLocal(source, { mode: "authorize" }, this.abort.signal);
                if (!("authorized" in response))
                    throw new Error("Missing Automation authorization");
            }
            catch (error) {
                throw new MailRoomError(error instanceof LocalMailError ? error.message : "The Mail application could not be connected.", 409);
            }
        }
        const next = new Set(current);
        if (enabled)
            next.add(source);
        else
            next.delete(source);
        await mkdir(dirname(this.configPath), { recursive: true, mode: 0o700 });
        const temp = `${this.configPath}.${randomUUID()}.tmp`;
        try {
            await writeFile(temp, JSON.stringify([...next]), { mode: 0o600, flag: "wx" });
            await rename(temp, this.configPath);
        }
        finally {
            await rm(temp, { force: true });
        }
        this.invalidate();
        return { enabled };
    }
    async readConfig() {
        try {
            const flags = JSON.parse(await readFile(this.configPath, "utf8"));
            if (!Array.isArray(flags))
                throw new Error("Invalid local Mail source list");
            return new Set(localMailSources.filter(source => flags.includes(source)));
        }
        catch (error) {
            if (error.code === "ENOENT")
                return new Set();
            throw new MailRoomError("The local Mail settings could not be read.", 500);
        }
    }
    async snapshot() {
        if (this.abort.signal.aborted)
            throw new MailRoomError("Mail is shutting down.", 503);
        if (this.cache && this.cache.expires > Date.now())
            return this.cache.value;
        this.inFlight ??= this.readLatest().finally(() => { this.inFlight = undefined; });
        return this.inFlight;
    }
    async readLatest() {
        let revision;
        let value;
        do {
            revision = this.revision;
            value = await this.read();
        } while (revision !== this.revision && !this.abort.signal.aborted);
        if (this.abort.signal.aborted)
            throw new MailRoomError("Mail is shutting down.", 503);
        this.cache = { value, expires: Date.now() + refreshIntervalMs };
        return value;
    }
    async read() {
        const snapshot = { local: [], connections: [], providerAvailable: this.accounts.available };
        const messages = new Map();
        const tasks = [];
        if (this.localAvailable) {
            const enabled = await this.readConfig().catch(() => {
                snapshot.localError = "The local Mail settings could not be read.";
                return new Set();
            });
            snapshot.local = localMailSources.map(source => ({ source, enabled: enabled.has(source) }));
            for (const source of enabled)
                tasks.push(this.readLocalConnections(source, messages));
        }
        if (this.accounts.available) {
            try {
                for (const account of this.accounts.list("mail"))
                    tasks.push(this.readMicrosoft(account, messages));
            }
            catch {
                snapshot.providerError = "The private Microsoft account store could not be read.";
            }
        }
        snapshot.connections = (await Promise.all(tasks)).flat();
        return { snapshot, messages };
    }
    async readLocalConnections(source, refs) {
        try {
            const result = await this.readLocal(source, { mode: "list" }, this.abort.signal);
            if (!("mailboxes" in result))
                throw new Error("Unexpected Mail response");
            return result.mailboxes.map((mailbox) => ({
                id: hashId(source, mailbox.id), label: mailbox.label, source, status: "ready",
                messages: mapMessages(mailbox.messages, source, mailbox.id, refs),
            }));
        }
        catch (error) {
            return [{
                    id: source, label: source === "apple-mail" ? "Apple Mail" : "Outlook for Mac",
                    source, status: "error", messages: [],
                    detail: error instanceof LocalMailError ? error.message : "The local Inbox could not be read.",
                }];
        }
    }
    async readMicrosoft(account, refs) {
        const connection = {
            id: hashId("microsoft", account.id), accountId: account.id, label: account.label,
            source: "microsoft", status: "ready", messages: [],
        };
        if (account.enabled === false)
            return [{ ...connection, enabled: false }];
        try {
            const response = await this.accounts.get("mail", account.id, `${inbox}?$top=${maxMessages}&$select=${fields}&$orderby=receivedDateTime%20desc`, prefer);
            if (!Array.isArray(response.value))
                throw new Error("Invalid Microsoft Mail response");
            const messages = response.value.slice(0, maxMessages).flatMap(graphMessage);
            connection.messages = mapMessages(messages, "microsoft", account.id, refs);
        }
        catch {
            connection.status = "error";
            connection.detail = "Microsoft could not read this Inbox. Check the account and Mail consent.";
        }
        return [connection];
    }
    async readMessage(id, offset) {
        const message = (await this.snapshot()).messages.get(id);
        if (!message)
            throw new MailRoomError("This message is no longer in the recent Inbox.", 404);
        const revision = this.revision;
        let detail;
        try {
            if (message.source === "microsoft") {
                const response = await this.accounts.get("mail", message.accountId, `/me/messages/${encodeURIComponent(message.messageId)}?$select=body`, prefer);
                const body = response.body;
                detail = plainText(body?.contentType === "text" ? body.content : undefined, offset);
            }
            else {
                const result = await this.readLocal(message.source, {
                    mode: "message", accountId: message.accountId, messageId: message.messageId, ...(offset ? { offset } : {}),
                }, this.abort.signal);
                detail = "text" in result ? result : { text: null };
            }
        }
        catch (error) {
            throw new MailRoomError(error instanceof LocalMailError ? error.message : "This message could not be read.", 409);
        }
        if (this.revision !== revision || this.abort.signal.aborted)
            throw new MailRoomError("The connection changed. Reopen this message.", 409);
        return detail;
    }
}
function plainText(value, offset) {
    if (typeof value !== "string")
        return { text: null };
    let end = offset + maxBody;
    const tail = value.charCodeAt(end - 1);
    if (end < value.length && tail >= 0xd800 && tail <= 0xdbff)
        end--;
    return end < value.length
        ? { text: value.slice(offset, end), truncated: true, nextOffset: end }
        : { text: value.slice(offset), truncated: false };
}
function graphMessage(value) {
    if (!value || typeof value !== "object")
        return [];
    const { id, subject, bodyPreview, from, receivedDateTime, isRead } = value;
    if (typeof id !== "string" || !id || typeof receivedDateTime !== "string" || !Number.isFinite(Date.parse(receivedDateTime)))
        return [];
    const sender = from?.emailAddress?.name || from?.emailAddress?.address;
    return [{
            id, subject: typeof subject === "string" ? subject.slice(0, 500) : "",
            ...(typeof bodyPreview === "string" && bodyPreview.trim() ? { preview: bodyPreview.trim().slice(0, 240) } : {}),
            sender: typeof sender === "string" ? sender.slice(0, 500) : "",
            receivedAt: receivedDateTime,
            unread: typeof isRead === "boolean" ? !isRead : null,
        }];
}
function mapMessages(messages, source, accountId, refs) {
    return messages.flatMap(message => {
        const id = hashId(source, accountId, message.id);
        if (refs.has(id))
            return [];
        refs.set(id, { source, accountId, messageId: message.id });
        return [{ ...message, id }];
    });
}
function hashId(...parts) {
    return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
