import { randomBytes } from "node:crypto";
import { z } from "zod";
import { pluginId, RelayError } from "./types.js";
const selection = z.object({ id: pluginId, enabled: z.boolean() }).strict();
export class PluginHooks {
    save;
    registered = new Map();
    errors = new Map();
    constructor(plugins, save) {
        this.save = save;
        for (const plugin of plugins) {
            if (this.registered.has(plugin.id))
                throw new Error("Duplicate notification plugin.");
            this.registered.set(pluginId.parse(plugin.id), plugin);
        }
    }
    list(config) {
        return [...this.registered.values()].map(({ id, label, delivery }) => ({
            id, label, delivery, issue: this.errors.get(id),
            enabled: !!config?.plugins.some(item => item.id === id && !item.removing && item.delivery === delivery)
        }));
    }
    async change(config, client, input) {
        const data = selection.safeParse(input);
        const plugin = data.success && this.registered.get(data.data.id);
        if (!data.success || !plugin)
            throw new RelayError("Unknown desktop notification plugin.");
        const entry = config.plugins.find(item => item.id === plugin.id);
        if (entry)
            entry.removing = !data.data.enabled;
        else if (data.data.enabled) {
            if (config.plugins.length >= 28)
                throw new RelayError("No more plugin routes are available.", 409);
            config.plugins.push({ id: plugin.id, routeId: randomBytes(16).toString("hex"),
                secret: randomBytes(32).toString("hex"), delivery: plugin.delivery });
        }
        this.save(config);
        await this.sync(config, client, plugin.id);
    }
    async sync(config, client, id) {
        for (const item of [...config.plugins]) {
            if (id && id !== item.id)
                continue;
            const plugin = this.registered.get(item.id);
            try {
                // A plugin update cannot silently opt a user into sending payloads.
                if (item.removing || !plugin || plugin.delivery !== item.delivery) {
                    item.removing = true;
                    await client.route(item.routeId);
                    await plugin?.unsubscribe();
                    config.plugins = config.plugins.filter(route => route !== item);
                }
                else {
                    const url = await client.route(item.routeId, {
                        validation: "hmac-sha256", delivery: item.delivery, secret: item.secret
                    });
                    await plugin.subscribe({ url, secret: item.secret });
                }
                this.errors.delete(item.id);
            }
            catch {
                this.errors.set(item.id, "Could not synchronize this webhook. Check the connection and retry.");
            }
            this.save(config);
        }
    }
    async deliver(config, event) {
        const route = config.plugins.find(item => item.routeId === event.routeId && !item.removing);
        const plugin = route && this.registered.get(route.id);
        if (!plugin || plugin.delivery !== route?.delivery)
            return false;
        await plugin.receive({ id: event.id, ...(plugin.delivery === "json" ? { body: event.body } :
                plugin.delivery === "raw" && event.bodyBase64 !== undefined ? { bytes: Buffer.from(event.bodyBase64, "base64") } : {}) });
        return true;
    }
}
