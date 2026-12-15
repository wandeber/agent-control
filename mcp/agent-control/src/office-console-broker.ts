import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, realpathSync, unlinkSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { defaultStatePath } from "./core/paths.js";
import {
  officeDestinationSchema, type OfficeDestination, type resolveOfficeDestination,
} from "./office-console-destinations.js";
import type { OfficeConsoleTarget } from "./office-console-protocol.js";

export const OFFICE_CONSOLE_POLL = "/api/control/office-console/poll";
const tabLifetime = 6_000;
const commandLifetime = 18_000;
const receiptWait = 4_000;
const maxPages = 128;

const pageIdentity = z.object({ tabId: z.string().uuid(), pageId: z.string().uuid() });
const receiptSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(["applied", "unavailable"]),
  message: z.string().max(512).optional(),
}).strict();
export const officeConsolePollSchema = pageIdentity.extend({
  visible: z.boolean(),
  focused: z.boolean(),
  receipt: receiptSchema.optional(),
}).strict();

const commandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("navigate"), destination: officeDestinationSchema }).strict(),
  z.object({ action: z.literal("reload") }).strict(),
]);
const dispatchSchema = pageIdentity.extend({ command: commandSchema }).strict();
type Command = z.infer<typeof commandSchema>;
type Page = z.infer<typeof pageIdentity>;
type Poll = z.infer<typeof officeConsolePollSchema>;
type Receipt = z.infer<typeof receiptSchema>;
type Resolution = Awaited<ReturnType<typeof resolveOfficeDestination>>;
type BrowserCommand = {
  id: string;
  expiresAt: number;
} & ({ action: "navigate"; target: OfficeConsoleTarget } | { action: "reload" });
type Pending = { command: BrowserCommand; pageId: string; delivered: boolean; receipt?: Receipt };
type LivePage = Page & { visible: boolean; focused: boolean; expiresAt: number };

export type OfficeConsoleDispatchResult =
  | { status: "applied" | "unavailable" | "queued"; commandId: string; message?: string }
  | { status: "no_console" | "ambiguous_console" | "busy" | "broker_unavailable"; message: string }
  | Exclude<Resolution, { target: OfficeConsoleTarget }>;

const missing = (): OfficeConsoleDispatchResult => ({
  status: "no_console", message: "No visible local Agent Control console is connected. Open the console and try again.",
});
const unavailable = (): OfficeConsoleDispatchResult => ({
  status: "broker_unavailable", message: "The private local Office console connection is unavailable.",
});
const pageKey = ({ tabId, pageId }: Page) => tabId + "/" + pageId;

function registry(create: boolean): { directory: string; scope: string; uid: number } {
  const uid = process.geteuid?.();
  const statePath = defaultStatePath();
  if (uid === undefined || statePath === ":memory:") throw new Error("The Office console requires private local IPC and a shared state file.");
  const scope = createHash("sha256").update(realpathSync(statePath)).digest("hex").slice(0, 24);
  // A fixed, short path accommodates the Unix socket path limit on macOS and Linux.
  const directory = join("/tmp", "agent-control-office-" + uid);
  if (create) {
    try { mkdirSync(directory, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o777) !== 0o700) {
    throw new Error("The Office console registry must be private and owned by the current user.");
  }
  return { directory, scope, uid };
}

async function parseBody(message: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of message) {
    size += chunk.length;
    if (size > 16_384) throw new Error("The Office console IPC message exceeds its size limit.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function rpc(path: string, operation: string, signal: AbortSignal, body?: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const outgoing = request({ socketPath: path, path: operation, method: body ? "POST" : "GET", signal, agent: false }, incoming => {
      if (incoming.statusCode !== 200) { incoming.resume(); reject(new Error("The Office console refused the local request.")); }
      else void parseBody(incoming).then(resolve, reject);
    });
    outgoing.on("error", reject);
    outgoing.end(body && JSON.stringify(body));
  });
}

/** Contact existing console servers for this state file without launching a browser or a server. */
export async function dispatchOfficeConsoleCommand(command: Command, signal?: AbortSignal): Promise<OfficeConsoleDispatchResult> {
  signal?.throwIfAborted();
  const input = commandSchema.parse(command);
  let entries: { path: string; stale: boolean }[];
  try {
    const { directory, scope, uid } = registry(false);
    entries = readdirSync(directory).filter(name => new RegExp(`^${scope}-[0-9a-f]{24}\\.sock$`).test(name)).flatMap(name => {
      const path = join(directory, name);
      try {
        const stat = lstatSync(path);
        return stat.isSocket() && stat.uid === uid ? [{ path, stale: Date.now() - stat.mtimeMs > 60_000 }] : [];
      } catch { return []; }
    });
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? missing() : unavailable();
  }
  const boundedSignal = (ms: number) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
  const responses = await Promise.allSettled(entries.map(async ({ path, stale }) => {
    try {
      const pages = await rpc(path, "/consoles", boundedSignal(1_000)) as (Page & { focused: boolean })[];
      return pages.map(page => ({ path, ...page }));
    } catch (error) {
      // A killed process may leave a socket file. Random per-server names are never reused.
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ECONNREFUSED") {
        if (stale) try { unlinkSync(path); } catch { /* The owning server already cleaned up. */ }
        return [];
      }
      throw error;
    }
  }));
  signal?.throwIfAborted();
  if (responses.some(result => result.status === "rejected")) return unavailable();
  const visible = responses.flatMap(result => result.status === "fulfilled" ? result.value : []);
  const focused = visible.filter(page => page.focused);
  const eligible = focused.length ? focused : visible;
  if (!eligible.length) return missing();
  if (eligible.length > 1) return {
    status: "ambiguous_console", message: "Several local Agent Control consoles could receive the command. Focus one console and try again.",
  };
  const { path, tabId, pageId } = eligible[0]!;
  try {
    return await rpc(path, "/command", boundedSignal(14_000), { tabId, pageId, command: input }) as OfficeConsoleDispatchResult;
  } catch {
    signal?.throwIfAborted();
    return unavailable();
  }
}

export class OfficeConsoleBroker {
  private readonly pages = new Map<string, LivePage>();
  private readonly pending = new Map<string, Pending>();
  private readonly resolving = new Set<string>();
  private listener?: Server;

  constructor(private readonly resolveDestination: (input: OfficeDestination) => Promise<Resolution>) {}

  async start() {
    try {
      const { directory, scope } = registry(true);
      const path = join(directory, `${scope}-${randomUUID().replaceAll("-", "").slice(0, 24)}.sock`);
      const listener = createServer((incoming, outgoing) => {
        const abort = new AbortController();
        outgoing.once("close", () => abort.abort());
        void this.handle(incoming, abort.signal).then(result => {
          if (!abort.signal.aborted) outgoing.end(JSON.stringify(result));
        }).catch(() => { if (!abort.signal.aborted) outgoing.end(JSON.stringify(unavailable())); });
      });
      await new Promise<void>((ready, failed) => {
        listener.once("error", failed);
        listener.listen(path, () => { listener.off("error", failed); ready(); });
      });
      listener.unref();
      this.listener = listener;
    } catch { /* The regular office and chat APIs remain available without private IPC. */ }
  }

  close() {
    this.listener?.close();
    this.listener?.closeAllConnections();
    this.pages.clear();
    this.pending.clear();
  }

  poll(input: Poll): { command?: BrowserCommand } {
    const now = Date.now();
    this.prune(now);
    const key = pageKey(input);
    if (!this.pages.has(key) && this.pages.size >= maxPages) return {};
    this.pages.set(key, {
      tabId: input.tabId, pageId: input.pageId, visible: input.visible, focused: input.focused, expiresAt: now + tabLifetime,
    });
    const pending = this.pending.get(input.tabId);
    if (!pending || !input.visible) return {};
    const previousPage = pending.pageId;
    const samePage = input.pageId === previousPage;
    const reload = pending.command.action === "reload";
    const validReceiptPage = reload ? !samePage || input.receipt?.status === "unavailable" : samePage;
    if (pending.delivered && input.receipt?.id === pending.command.id &&
        validReceiptPage) {
      pending.receipt = input.receipt;
      this.pending.delete(input.tabId);
      if (reload && !samePage) this.pages.delete(pageKey({ tabId: input.tabId, pageId: previousPage }));
      return {};
    }
    // A duplicated or newly opened document must not inherit another page's command.
    if (!samePage) return {};
    pending.delivered = true;
    return { command: pending.command };
  }

  private prune(now: number) {
    for (const [key, page] of this.pages) if (page.expiresAt <= now) this.pages.delete(key);
    for (const [tabId, pending] of this.pending) if (pending.command.expiresAt <= now) this.pending.delete(tabId);
  }

  private async handle(incoming: IncomingMessage, signal: AbortSignal) {
    this.prune(Date.now());
    if (incoming.method === "GET" && incoming.url === "/consoles") {
      return Array.from(this.pages.values()).filter(page => page.visible).map(({ tabId, pageId, focused }) => ({ tabId, pageId, focused }));
    }
    if (incoming.method !== "POST" || incoming.url !== "/command") throw new Error("Unknown Office console IPC operation.");
    const { tabId, pageId, command } = dispatchSchema.parse(await parseBody(incoming));
    const key = pageKey({ tabId, pageId });
    if (!this.pages.get(key)?.visible) return missing();
    if (this.pending.has(tabId) || this.resolving.has(tabId)) return {
      status: "busy", message: "The selected console already has a command in progress.",
    } satisfies OfficeConsoleDispatchResult;
    this.resolving.add(tabId);
    try {
      const destination = command.action === "navigate" ? await this.resolveDestination(command.destination) : undefined;
      if (destination && !("target" in destination)) return destination;
      signal.throwIfAborted();
      this.prune(Date.now());
      if (!this.pages.get(key)?.visible) return missing();
      const id = randomUUID();
      const expiresAt = Date.now() + commandLifetime;
      const browserCommand: BrowserCommand = destination
        ? { id, expiresAt, action: "navigate", target: destination.target }
        : { id, expiresAt, action: "reload" };
      const pending: Pending = { command: browserCommand, delivered: false, pageId };
      this.pending.set(tabId, pending);
      const waitUntil = Date.now() + receiptWait;
      try {
        while (!pending.receipt && Date.now() < waitUntil) await delay(50, undefined, { signal });
      } catch (error) {
        if (this.pending.get(tabId) === pending) this.pending.delete(tabId);
        throw error;
      }
      if (pending.receipt) return {
        status: pending.receipt.status, commandId: id, message: pending.receipt.message,
      } satisfies OfficeConsoleDispatchResult;
      return {
        status: "queued", commandId: id, message: "The command is queued. The console has not confirmed that it applied it.",
      } satisfies OfficeConsoleDispatchResult;
    } finally { this.resolving.delete(tabId); }
  }
}
