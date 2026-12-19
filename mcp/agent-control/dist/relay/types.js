import { z } from "zod";
export class RelayError extends Error {
    status;
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}
export const source = z.object({
    service: z.enum(["mail", "teams", "calendar"]),
    account: z.string().regex(/^[0-9a-f]{64}$/)
});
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
export function endpoint(config) {
    if (!config.domain)
        throw new RelayError("Connect your Worker first.", 409);
    return "https://" + config.name + "." + config.domain + ".workers.dev";
}
