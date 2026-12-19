import { join } from "node:path";
import { defaultControlHome } from "../core/paths.js";
import type { LocalCredentialStore } from "../core/local-credential-store.js";
import { TeamsGraph, TeamsProviderError } from "./teams-graph.js";
import { readLocalTeams, readTeamsSources } from "./teams-local.js";
import { MicrosoftAccountLinks } from "./microsoft-accounts.js";
import type { TeamsAudioLoaders } from "./teams-content.js";
import type { RoomSnapshot } from "./types.js";

export const TEAMS_ROOM_ROUTE = "/api/control/rooms/teams";
const MAX_AGE_MS = 15_000;

export class TeamsRoom {
  private readonly abort = new AbortController();
  readonly graph: TeamsGraph;
  readonly accountLinks: MicrosoftAccountLinks;
  private readonly providerAvailable = process.platform !== "win32";
  private revision = 0;
  private cache?: { value: RoomSnapshot; expires: number };
  private inFlight?: Promise<RoomSnapshot>;
  private audio: TeamsAudioLoaders = new Map();
  private audioRequests = 0;

  constructor(private readonly credentials: LocalCredentialStore,
    private readonly configPath = join(defaultControlHome(), "rooms", "teams.json")) {
    this.graph = new TeamsGraph(credentials, this.abort.signal);
    this.accountLinks = new MicrosoftAccountLinks(credentials, async () => {
      const room = await this.snapshot();
      return room.connections.flatMap(connection => connection.mode === "local" && connection.accountLabel
        ? [{ id: connection.id, label: connection.accountLabel }] : []);
    });
  }

  close() { this.abort.abort(); }

  async route(method: string | undefined, path: string, body: () => Promise<unknown>, _search?: URLSearchParams, signal?: AbortSignal) {
    if (method === "GET" && path === "") return this.snapshot();
    const audio = path.match(/^\/audio\/([a-f0-9]{64})$/)?.[1];
    if (method === "GET" && audio) return this.readAudio(audio, signal);
    if ((method === "GET" && path === "/available")
      || (method === "POST" && (path === "/sign-in" || path.startsWith("/link/")))) {
      if (!this.providerAvailable) throw new TeamsProviderError("Microsoft sign-in is unavailable on this Windows build. Use a configured local source.", 409);
      const result = await this.accountLinks.route("teams", this.graph, method, path, body);
      if ("status" in result && result.status === "connected") this.invalidate();
      return result;
    }
    const signIn = path.match(/^\/sign-in\/([a-f0-9-]{36})$/)?.[1];
    if (signIn && method === "POST") {
      const result = await this.graph.poll(signIn);
      if (result.status === "connected") this.invalidate();
      return result;
    }
    if (signIn && method === "DELETE") {
      this.graph.cancel(signIn);
      return { canceled: true };
    }
    const account = path.match(/^\/connections\/([a-f0-9]{64})$/)?.[1];
    if (account && method === "DELETE" && this.providerAvailable) {
      this.graph.disconnect(account);
      this.invalidate();
      return { disconnected: true };
    }
    throw new TeamsProviderError("Unknown Teams room operation.", 404);
  }

  invalidate() {
    this.revision++;
    this.cache = undefined;
    this.audio.clear();
  }

  private async readAudio(id: string, signal?: AbortSignal) {
    const entry = this.audio.get(id);
    if (!entry) throw new TeamsProviderError("This Teams audio is no longer in the loaded messages. Refresh Teams and try again.", 404);
    if (this.audioRequests >= 4) throw new TeamsProviderError("Too many Teams audio requests. Try again in a moment.", 429);
    const deadline = AbortSignal.any([this.abort.signal, AbortSignal.timeout(25_000), ...(signal ? [signal] : [])]);
    const revision = this.revision;
    this.audioRequests++;
    try {
      const data = await entry.load(deadline);
      if (!data || revision !== this.revision || deadline.aborted) throw new TeamsProviderError("The Teams connection could not provide this audio.", 404);
      return data;
    } finally { this.audioRequests--; }
  }

  private async snapshot(): Promise<RoomSnapshot> {
    if (this.cache && this.cache.expires > Date.now()) return this.cache.value;
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.readLatest().finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  private async readLatest() {
    let revision: number;
    let value: RoomSnapshot;
    let audio: TeamsAudioLoaders;
    do {
      revision = this.revision;
      audio = new Map();
      value = await this.read(audio);
    } while (revision !== this.revision && !this.abort.signal.aborted);
    const visible = new Set(value.connections.filter(connection => connection.status === "ready" || connection.status === "partial")
      .flatMap(connection => [...connection.messages, ...connection.mentions]).map(message => message.id));
    this.audio = new Map([...audio].filter(([, entry]) => visible.has(entry.messageId)));
    this.cache = { value, expires: Date.now() + MAX_AGE_MS };
    return value;
  }

  private async read(audio: TeamsAudioLoaders): Promise<RoomSnapshot> {
    const { local, sources } = readTeamsSources(this.configPath);
    const result: RoomSnapshot = { room: "teams", local, connections: [], providerAvailable: this.providerAvailable };
    const reads = sources.map(source => readLocalTeams(source, this.abort.signal, audio));
    if (this.providerAvailable) {
      try { reads.push(...this.credentials.listTeamsAccounts().map(account => this.graph.read(account, audio))); }
      catch { result.providerError = "The private Microsoft account store could not be read."; }
    }
    result.connections = await Promise.all(reads);
    return result;
  }
}
