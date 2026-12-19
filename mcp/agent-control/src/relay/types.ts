import { z } from "zod";

export class RelayError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export const source = z.object({
  service: z.enum(["mail", "teams", "calendar"]),
  account: z.string().regex(/^[0-9a-f]{64}$/)
});
export type RelaySource = z.infer<typeof source>;
export type Service = RelaySource["service"];

const secret = z.string().regex(/^[0-9a-f]{64}$/);
export const pluginId = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
export const subdomain = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
export const relayConfig = z.object({
  name: z.string().regex(/^ac-alerts-[a-f0-9]{20}$/),
  key: secret,
  domain: subdomain.optional(),
  active: z.boolean(),
  setup: z.string().regex(/^install-[a-zA-Z0-9]{6}$/).optional(),
  plugins: z.array(z.object({
    id: pluginId, routeId: z.string().regex(/^[0-9a-f]{32}$/), secret,
    delivery: z.enum(["notification", "json", "raw"]), removing: z.boolean().optional()
  }).strict()).max(28),
  watches: z.array(source.extend({
    routeId: z.string().regex(/^[0-9a-f]{32}$/), secret,
    subscriptionId: z.string().uuid().optional(), expires: z.number().optional(),
    removing: z.boolean().optional()
  }).strict()).max(36)
}).strict();
export type RelayConfig = z.infer<typeof relayConfig>;
export type Watch = RelayConfig["watches"][number];

export function endpoint(config: RelayConfig) {
  if (!config.domain) throw new RelayError("Connect your Worker first.", 409);
  return "https://" + config.name + "." + config.domain + ".workers.dev";
}

export interface RelayStatus {
  available: boolean;
  state: "off" | "connecting" | "connected" | "reconnecting" | "paused";
  name?: string;
  url?: string;
  command?: string;
  lastEvent?: number;
  lastTest?: number;
  issue?: string;
  pendingRemoval: boolean;
  plugins: { id: string; label: string; delivery: string; enabled: boolean; issue?: string }[];
  accounts: (RelaySource & {
    label: string;
    enabled: boolean;
    needsConsent: boolean;
    issue?: string;
    expires?: number;
  })[];
}
