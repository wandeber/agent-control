import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { TeamsAccountCredential, LocalCredentialStore } from "../core/local-credential-store.js";
import { fields, string } from "./teams-content.js";
import type { DeviceSignIn, MicrosoftAccountCandidate, MicrosoftService, SignInResult } from "./types.js";
import { manageSubscription, type SubscriptionChange } from "../relay/graph.js";

export const GRAPH = "https://graph.microsoft.com/v1.0";
const LOGIN = "https://login.microsoftonline.com";
const permissions = { teams: "Chat.Read", calendar: "Calendars.ReadBasic", mail: "Mail.Read" };
const INTERVAL = 5_000;

export class MicrosoftError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const accountInput = z.object({ clientId: z.string().uuid(), tenant: z.union([z.enum(["organizations", "common", "consumers"]), z.string().uuid()]),
  calendarNotifications: z.literal(true).optional() }).strict();
type AccountInput = z.infer<typeof accountInput>;
type AccountIdentity = { userId: string } | { accountLabel: string };
type LocalAccount = Pick<MicrosoftAccountCandidate, "id" | "label">;
type Poll = DeviceSignIn & AccountInput & { expected?: AccountIdentity; deviceCode: string; nextPoll: number; inFlight?: Promise<SignInResult> };
type Access = { token: string; expiresAt: number };
type AccountStore = Pick<LocalCredentialStore, "listTeamsAccounts" | "readTeamsAccount" | "writeTeamsAccount" | "removeTeamsAccount">;

export class MicrosoftSession {
  private readonly signIns = new Map<string, Poll>();
  private readonly access = new Map<string, Access>();

  constructor(protected readonly store: AccountStore, private readonly signal: AbortSignal,
    protected readonly request: typeof fetch = fetch, protected readonly now: () => number = Date.now,
    private readonly service: MicrosoftService = "teams") {}

  private permission(calendarNotifications = false) {
    return this.service === "calendar" && calendarNotifications ? "Calendars.Read" : permissions[this.service];
  }

  private scope(calendarNotifications = false) {
    return `https://graph.microsoft.com/${this.permission(calendarNotifications)} https://graph.microsoft.com/User.Read offline_access`;
  }

  async start(input: unknown, expected?: AccountIdentity): Promise<DeviceSignIn> {
    const parsed = accountInput.safeParse(input);
    if (!parsed.success || (this.service === "teams" && ["common", "consumers"].includes(parsed.data.tenant))) throw new MicrosoftError("Enter an Entra application ID and a tenant ID, or use organizations.", 400);
    for (const [id, poll] of this.signIns) if (poll.expiresAt <= this.now()) this.signIns.delete(id);
    if (this.signIns.size >= 8) throw new MicrosoftError("Too many sign-ins are pending.", 429);
    const { clientId, tenant, calendarNotifications } = parsed.data;
    if (calendarNotifications && this.service !== "calendar") throw new MicrosoftError("This option only applies to Calendar.", 400);
    const { ok, body } = await this.oauth(tenant, "devicecode", { client_id: clientId, scope: this.scope(calendarNotifications) });
    const userCode = string(body.user_code);
    const deviceCode = string(body.device_code);
    const verificationUrl = safeVerificationUrl(string(body.verification_uri));
    const intervalMs = typeof body.interval === "number" ? Math.max(INTERVAL, body.interval * 1000) : INTERVAL;
    const ttl = typeof body.expires_in === "number" ? Math.min(body.expires_in, 1800) * 1000 : 0;
    if (!ok || !userCode || !deviceCode || !verificationUrl || ttl <= 0) {
      throw new MicrosoftError("Microsoft could not start device sign-in. Check the tenant, application ID and public client settings.", 502);
    }
    const receipt = { id: randomUUID(), userCode, verificationUrl, expiresAt: this.now() + ttl, intervalMs };
    this.signIns.set(receipt.id, { ...receipt, ...parsed.data, expected, deviceCode, nextPoll: this.now() + intervalMs });
    return receipt;
  }

  poll(id: string): Promise<SignInResult> {
    const poll = this.signIns.get(id);
    if (!poll || poll.expiresAt <= this.now()) {
      this.signIns.delete(id);
      throw new MicrosoftError("This Microsoft sign-in has expired. Start a new sign-in.", 404);
    }
    if (poll.inFlight) return poll.inFlight;
    if (poll.nextPoll > this.now()) return Promise.resolve({ status: "pending", intervalMs: poll.nextPoll - this.now() });
    poll.nextPoll = this.now() + poll.intervalMs;
    poll.inFlight = this.complete(poll).finally(() => { poll.inFlight = undefined; });
    return poll.inFlight;
  }

  cancel(id: string): void { this.signIns.delete(id); }

  disconnect(id: string): void {
    this.store.removeTeamsAccount(id);
    this.access.delete(id);
  }

  private async complete(poll: Poll): Promise<SignInResult> {
    const { ok, body } = await this.oauth(poll.tenant, "token", { client_id: poll.clientId,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: poll.deviceCode });
    if (!ok) {
      if (body.error === "slow_down") { poll.intervalMs += 5_000; poll.nextPoll = this.now() + poll.intervalMs; }
      if (body.error === "slow_down" || body.error === "authorization_pending") return { status: "pending", intervalMs: poll.intervalMs };
      this.signIns.delete(poll.id);
      throw new MicrosoftError(body.error === "authorization_declined" ? "Microsoft sign-in was declined."
        : "Microsoft could not authorize this account. Check the application permissions and tenant policy.", 409);
    }
    try {
      const token = readAccess(body, this.now());
      const refreshToken = string(body.refresh_token);
      if (!token || !refreshToken) throw new MicrosoftError("Microsoft did not return usable credentials for this account.", 409);
      const me = await this.graph(token.token, "/me?$select=id,displayName,userPrincipalName");
      const userId = string(me.id);
      const principal = string(me.userPrincipalName);
      const label = principal || string(me.displayName);
      if (!userId || !label) throw new MicrosoftError("The signed-in Microsoft account could not be identified.", 409);
      const expected = poll.expected;
      if (expected && ("userId" in expected ? expected.userId !== userId
        : expected.accountLabel.toLowerCase() !== principal?.toLowerCase())) {
        throw new MicrosoftError("Sign in with the Microsoft account you selected.", 409);
      }
      if (!hasPermission(body, this.permission(poll.calendarNotifications))) {
        throw new MicrosoftError("Microsoft did not grant the required read permission.", 403);
      }
      if (!this.signIns.has(poll.id)) throw new MicrosoftError("Microsoft sign-in was canceled.", 409);
      const id = createHash("sha256").update(JSON.stringify([poll.tenant.toLowerCase(), poll.clientId.toLowerCase(), userId])).digest("hex");
      if (!this.store.readTeamsAccount(id) && this.store.listTeamsAccounts().length >= 12) {
        throw new MicrosoftError("Disconnect a Microsoft account before adding another.", 409);
      }
      this.store.writeTeamsAccount({ id, tenant: poll.tenant, clientId: poll.clientId, userId, label: label.slice(0, 256), refreshToken,
        ...(poll.calendarNotifications ? { calendarNotifications: true } : {}) });
      this.access.set(id, token);
      return { status: "connected", connectionId: `provider:${id}` };
    } finally { this.signIns.delete(poll.id); }
  }

  private readonly renewals = new Map<string, Promise<string>>();
  protected async token(account: TeamsAccountCredential): Promise<string> {
    const running = this.renewals.get(account.id);
    if (running) return running;
    const pending = this.renew(account).finally(() => { this.renewals.delete(account.id); });
    this.renewals.set(account.id, pending);
    return pending;
  }

  private async renew(account: TeamsAccountCredential): Promise<string> {
    const cached = this.access.get(account.id);
    if (cached && cached.expiresAt > this.now() + 60_000) return cached.token;
    const { ok, body } = await this.oauth(account.tenant, "token", { client_id: account.clientId,
      grant_type: "refresh_token", refresh_token: account.refreshToken, scope: this.scope(account.calendarNotifications) });
    const access = ok && readAccess(body, this.now());
    if (!access) {
      if (body.error === "invalid_grant" || body.error === "interaction_required") throw new MicrosoftError("Microsoft authorization expired.", 401);
      throw new MicrosoftError("Could not renew Microsoft authorization.", 502);
    }
    const current = this.store.readTeamsAccount(account.id);
    if (!current || current.refreshToken !== account.refreshToken) throw new MicrosoftError("Microsoft connection changed during refresh.", 409);
    const refreshToken = string(body.refresh_token);
    if (refreshToken && refreshToken !== current.refreshToken) this.store.writeTeamsAccount({ ...current, refreshToken });
    this.access.set(account.id, access);
    return access.token;
  }

  async link(account: TeamsAccountCredential, source: LocalCredentialStore) {
    // Only try an already consented grant on explicit selection. Never reuse
    // another room's access token or fall back to broader permissions.
    const { ok, body } = await this.oauth(account.tenant, "token", { client_id: account.clientId,
      grant_type: "refresh_token", refresh_token: account.refreshToken, scope: this.scope() });
    const access = ok && readAccess(body, this.now());
    const refreshToken = string(body.refresh_token);
    if (["interaction_required", "consent_required", "invalid_grant", "login_required"].includes(String(body.error))
        || (ok && !hasPermission(body, this.permission()))) {
      if (source.readTeamsAccount(account.id)?.refreshToken !== account.refreshToken) {
        throw new MicrosoftError("The Microsoft connection changed. Try again.", 409);
      }
      return { status: "consent-required" as const, signIn: await this.start({ clientId: account.clientId, tenant: account.tenant },
        { userId: account.userId }) };
    }
    if (!access || !refreshToken) throw new MicrosoftError("Microsoft could not reuse this connection. Try again or sign in again.", 502);
    const me = await this.graph(access.token, "/me?$select=id");
    if (me.id !== account.userId || source.readTeamsAccount(account.id)?.refreshToken !== account.refreshToken)
      throw new MicrosoftError("The Microsoft connection changed. Try again.", 409);
    if (!this.store.readTeamsAccount(account.id) && this.store.listTeamsAccounts().length >= 12)
      throw new MicrosoftError("Disconnect a Microsoft account before adding another.", 409);
    this.store.writeTeamsAccount({ ...account, refreshToken, calendarNotifications: undefined, mailDisabled: undefined });
    this.access.set(account.id, access);
    return { status: "connected" as const, connectionId: account.id };
  }

  list() {
    return this.store.listTeamsAccounts().map(({ id, label, mailDisabled }) => ({
      id, label, ...(this.service === "mail" && mailDisabled ? { enabled: false } : {})
    }));
  }

  setMailEnabled(id: string, enabled: boolean) {
    const current = this.store.readTeamsAccount(id);
    if (!current) throw new MicrosoftError("That Microsoft account is no longer connected.", 404);
    this.store.writeTeamsAccount({ ...current, mailDisabled: enabled ? undefined : true });
    if (!enabled) this.access.delete(id);
    return { enabled };
  }

  notificationAccounts() {
    return this.store.listTeamsAccounts().filter(account => !account.mailDisabled).map(({ id, label, calendarNotifications }) => ({
      service: this.service, account: id, label, needsConsent: this.service === "calendar" && !calendarNotifications
    }));
  }

  async subscription(id: string, change: SubscriptionChange) {
    const account = this.store.readTeamsAccount(id);
    if (!account || (this.service === "calendar" && !account.calendarNotifications))
      throw new MicrosoftError("Connect this account with notification access first.", 409);
    const token = await this.token(account);
    return manageSubscription(this.request, this.requestSignal(), token, this.service, account.userId, change);
  }

  async get(id: string, path: string, headers?: Record<string, string>) {
    if (!path.startsWith("/me/")) throw new MicrosoftError("Unknown Graph resource.", 400);
    const account = this.store.readTeamsAccount(id);
    if (!account || account.mailDisabled) throw new MicrosoftError("Microsoft account is unavailable in this room.", 404);
    const token = await this.token(account);
    const active = this.store.readTeamsAccount(id);
    if (!active || active.mailDisabled) {
      throw new MicrosoftError("Microsoft account is unavailable in this room.", 404);
    }
    const response = await this.request(GRAPH + path, { method: "GET", signal: this.requestSignal(), redirect: "error",
      headers: { Authorization: `Bearer ${token}`, ...(headers?.Prefer ? { Prefer: headers.Prefer } : {}) } });
    if (!response.ok) throw new MicrosoftError("Microsoft Graph request failed.", response.status);
    const result = fields(await response.json());
    const current = this.store.readTeamsAccount(id);
    if (!current || current.mailDisabled) throw new MicrosoftError("Microsoft account is unavailable in this room.", 404);
    return result;
  }

  private async oauth(tenant: string, operation: "devicecode" | "token", params: Record<string, string>) {
    const response = await this.request(`${LOGIN}/${tenant}/oauth2/v2.0/${operation}`, {
      method: "POST", body: new URLSearchParams(params), signal: this.requestSignal(), redirect: "error"
    });
    return { ok: response.ok, body: fields(await response.json()) };
  }

  protected requestSignal() { return AbortSignal.any([this.signal, AbortSignal.timeout(8_000)]); }

  protected async graph(token: string, path: string, body?: unknown) {
    const response = await this.request(`${GRAPH}${path}`, { signal: this.requestSignal(), redirect: "error",
      method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) } });
    if (!response.ok) throw new MicrosoftError("Microsoft Graph request failed.", response.status);
    return fields(await response.json());
  }

}

function hasPermission(response: Record<string, unknown>, permission: string) {
  const scopes = string(response.scope)?.toLowerCase().split(/\s+/) ?? [];
  return scopes.some(value => value.replace(/^https:\/\/graph\.microsoft\.com\//, "") === permission.toLowerCase());
}

function readAccess(body: Record<string, unknown>, now: number): Access | undefined {
  const token = string(body.access_token);
  if (!token || typeof body.expires_in !== "number" || body.expires_in <= 0) return;
  return { token, expiresAt: now + body.expires_in * 1000 };
}

function safeVerificationUrl(value: string | undefined) {
  if (!value) return;
  try {
    const url = new URL(value);
    const classic = ["https://microsoft.com", "https://www.microsoft.com"].includes(url.origin) && url.pathname === "/devicelogin";
    const current = url.origin === "https://login.microsoft.com" && url.pathname === "/device";
    if ((classic || current) && !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch { /* Only Microsoft's known, parameter-free device verification page is displayed. */ }
}

export class MicrosoftAccountLinks {
  constructor(private readonly store: LocalCredentialStore, private readonly localAccounts: () => Promise<LocalAccount[]> = async () => []) {}

  async route(service: MicrosoftService, session: MicrosoftSession, method: string | undefined, path: string, body: () => Promise<unknown>) {
    if (method === "POST" && path === "/sign-in") {
      const input = fields(await body());
      const { localAccountId, ...settings } = input;
      if (localAccountId === undefined) return session.start(settings);
      const local = service !== "teams" && (await this.localAccounts()).find(account => account.id === localAccountId);
      if (!local) throw new MicrosoftError("That Teams account is no longer available.", 404);
      return session.start(settings, { accountLabel: local.label });
    }

    const connected = session.list();
    const ids = new Set(connected.map(account => account.id));
    const localLabels = new Set(connected.map(account => account.label.toLowerCase()));
    const candidates = new Map<string, { account: TeamsAccountCredential; store: LocalCredentialStore; sources: MicrosoftService[] }>();
    const rooms: MicrosoftService[] = ["teams", "calendar", "mail"];
    for (const room of rooms) {
      if (room === service) continue;
      const store = room === "teams" ? this.store : this.store.forMicrosoft(room);
      for (const account of store.listTeamsAccounts()) {
        if (service === "teams" && ["common", "consumers"].includes(account.tenant)) continue;
        localLabels.add(account.label.toLowerCase());
        if (ids.has(account.id)) continue;
        const previous = candidates.get(account.id);
        if (previous) previous.sources.push(room);
        else candidates.set(account.id, { account, store, sources: [room] });
      }
    }
    if (method === "GET" && path === "/available") {
      const direct: MicrosoftAccountCandidate[] = Array.from(candidates.values(), ({ account, sources }) =>
        ({ id: account.id, label: account.label, kind: "microsoft", sources }));
      if (service === "teams") return direct;
      const local: MicrosoftAccountCandidate[] = (await this.localAccounts()).filter(account => !localLabels.has(account.label.toLowerCase()))
        .map(account => ({ ...account, kind: "local-teams", sources: ["teams"] }));
      return [...direct, ...local];
    }
    const candidate = candidates.get(path.slice("/link/".length));
    if (!candidate) throw new MicrosoftError("That Microsoft account is no longer available.", 404);
    return session.link(candidate.account, candidate.store);
  }
}

export class MicrosoftAccounts {
  readonly available = process.platform !== "win32";
  private readonly abort = new AbortController();
  readonly clients: Record<"calendar" | "mail", MicrosoftSession>;

  constructor(private readonly store: LocalCredentialStore, request: typeof fetch = fetch, now: () => number = Date.now,
    private readonly links = new MicrosoftAccountLinks(store)) {
    const session = (service: "calendar" | "mail") =>
      new MicrosoftSession(store.forMicrosoft(service), this.abort.signal, request, now, service);
    this.clients = { calendar: session("calendar"), mail: session("mail") };
  }

  close() { this.abort.abort(); }
  list(service: "calendar" | "mail") { return this.available ? this.clients[service].list() : []; }
  get(service: "calendar" | "mail", id: string, path: string, headers?: Record<string, string>) {
    if (!this.available) throw new MicrosoftError("Private Microsoft account storage is unavailable.", 409);
    return this.clients[service].get(id, path, headers);
  }

  async route(service: "calendar" | "mail", method: string | undefined, path: string, body: () => Promise<unknown>) {
    if (!this.available) throw new MicrosoftError("Private Microsoft account storage is unavailable.", 409);
    const session = this.clients[service];
    const signIn = path.match(/^\/sign-in\/([a-f0-9-]{36})$/)?.[1];
    if (method === "POST" && signIn) return session.poll(signIn);
    if (method === "DELETE" && signIn) { session.cancel(signIn); return { canceled: true }; }
    const id = path.match(/^\/connections\/([a-f0-9]{64})$/)?.[1];
    if (method === "DELETE" && id) { session.disconnect(id); return { disconnected: true }; }
    const mailToggle = service === "mail" && method === "POST" && path.match(/^\/connections\/([a-f0-9]{64})\/enabled$/)?.[1];
    if (mailToggle) {
      const input = z.object({ enabled: z.boolean() }).strict().safeParse(await body());
      if (!input.success) throw new MicrosoftError("Choose whether to use this account in Mail.", 400);
      if (!input.data.enabled && this.store.readRelay()?.watches.some(watch => watch.service === "mail" && watch.account === mailToggle)) {
        throw new MicrosoftError("Turn off Live updates for this Inbox before disabling it.", 409);
      }
      return session.setMailEnabled(mailToggle, input.data.enabled);
    }
    if ((method === "GET" && path === "/available")
      || (method === "POST" && (path === "/sign-in" || path.startsWith("/link/")))) {
      return this.links.route(service, session, method, path, body);
    }
    throw new MicrosoftError("Unknown room operation.", 404);
  }
}
