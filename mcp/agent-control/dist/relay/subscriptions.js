import { randomBytes } from "node:crypto";
import { RelayError } from "./types.js";
const key = (item) => item.service + "/" + item.account;
export const issue = (error) => error instanceof RelayError ? error.message :
    "Could not reach the service. Check the connection and permissions.";
const renewalMargin = 6 * 3600_000;
export class Subscriptions {
    providers;
    save;
    errors = new Map();
    lifecycle = new Set();
    constructor(providers, save) {
        this.providers = providers;
        this.save = save;
    }
    list(config) {
        return Object.values(this.providers).flatMap(provider => provider.notificationAccounts()).map(account => {
            const current = config?.watches.find(watch => key(watch) === key(account));
            return { ...account, enabled: !!current && !current.removing, expires: current?.expires,
                issue: current ? this.errors.get(current.routeId) : undefined };
        });
    }
    received(config, event) {
        const watch = config.watches.find(item => item.routeId === event.routeId && !item.removing);
        if (!watch || !watch.subscriptionId)
            return;
        if (event.lifecycle)
            this.lifecycle.add(event.routeId);
        return watch.service;
    }
    async change(config, client, item, enabled) {
        let watch = config.watches.find(entry => key(item) === key(entry));
        if (enabled) {
            const selected = this.list(config).find(account => key(account) === key(item));
            if (!selected || selected.needsConsent)
                throw new RelayError("Connect this Microsoft account with notification access first.", 409);
            if (!watch) {
                watch = { service: item.service, account: item.account, routeId: randomBytes(16).toString("hex"),
                    secret: randomBytes(32).toString("hex") };
                config.watches.push(watch);
            }
            delete watch.removing;
        }
        else if (watch)
            watch.removing = true;
        if (watch) {
            this.save(config);
            await this.sync(config, client, watch);
        }
    }
    async reconcile(config, client, force = false) {
        const accounts = this.list(config);
        for (const watch of [...config.watches]) {
            if (!accounts.some(account => key(account) === key(watch) && !account.needsConsent))
                watch.removing = true;
            if (!force && !watch.removing && !this.errors.has(watch.routeId) && !this.lifecycle.has(watch.routeId)
                && watch.expires && Date.now() + renewalMargin < watch.expires)
                continue;
            await this.sync(config, client, watch);
        }
    }
    async sync(config, client, watch) {
        const { routeId, secret, account, service } = watch;
        const provider = this.providers[service];
        try {
            if (watch.removing) {
                // Stop accepting deliveries even if Microsoft has already revoked the grant.
                await client.route(routeId);
                if (watch.subscriptionId && provider.notificationAccounts().some(item => item.account === account && !item.needsConsent)) {
                    await provider.subscription(account, { action: "remove", id: watch.subscriptionId });
                }
                config.watches = config.watches.filter(entry => entry !== watch);
            }
            else {
                const hook = { validation: "microsoft-graph", delivery: "notification", secret };
                const renew = this.lifecycle.has(routeId) || !watch.expires || watch.expires - Date.now() < renewalMargin;
                if (watch.expires && watch.expires <= Date.now()) {
                    delete watch.subscriptionId;
                    delete watch.expires;
                }
                if (watch.subscriptionId && renew) {
                    const renewed = await provider.subscription(account, { action: "renew", id: watch.subscriptionId });
                    watch.expires = renewed && Date.parse(renewed.expirationDateTime);
                    if (!renewed)
                        delete watch.subscriptionId;
                }
                if (!watch.subscriptionId) {
                    const url = await client.route(routeId, hook);
                    const created = await provider.subscription(account, { action: "create", secret, url });
                    if (!created)
                        throw new RelayError("No subscription was returned by Microsoft.", 502);
                    watch.subscriptionId = created.id;
                    watch.expires = Date.parse(created.expirationDateTime);
                    // Keep the receipt across a failed bind or process restart.
                    this.save(config);
                }
                await client.route(routeId, { ...hook, subscriptionId: watch.subscriptionId });
            }
            this.errors.delete(routeId);
            this.lifecycle.delete(routeId);
        }
        catch (error) {
            this.errors.set(routeId, issue(error));
        }
        this.save(config);
    }
}
