import { z } from "zod";
import { RelayClient } from "./client.js";
import { manualCommand, manualDomain, newConfig, prepareManual, provision, removeManualSecret } from "./install.js";
import { issue, Subscriptions } from "./subscriptions.js";
import { endpoint, RelayError, source } from "./types.js";
import { RoomUpdates } from "./updates.js";
import { PluginHooks } from "./plugins.js";
export const RELAY_ROUTE = "/api/control/rooms/relay";
const selection = source.extend({ enabled: z.boolean() }).strict();
export class PersonalRelay {
    store;
    request;
    connect;
    config;
    client;
    updates;
    subscriptions;
    hooks;
    stop = new AbortController();
    available = process.platform !== "win32";
    maintenance;
    busy = false;
    lastEvent;
    lastTest;
    failed;
    constructor(store, providers, invalidate, request = fetch, connect, plugins = []) {
        this.store = store;
        this.request = request;
        this.connect = connect;
        this.updates = new RoomUpdates(invalidate);
        this.subscriptions = new Subscriptions(providers, config => this.store.writeRelay(config));
        this.hooks = new PluginHooks(plugins, config => this.store.writeRelay(config));
    }
    start() {
        if (!this.available)
            return;
        try {
            this.config = this.store.readRelay();
            if (this.config?.active && this.config.domain) {
                this.open(this.config);
                void this.maintain(true);
            }
        }
        catch {
            this.failed = "Check access to the private relay settings before using live updates.";
        }
    }
    open(config) {
        this.client?.close();
        const client = new RelayClient(config, async (event) => {
            if (this.client !== client)
                return;
            const service = this.subscriptions.received(config, event);
            if (service) {
                this.lastEvent = Date.now();
                this.updates.changed(service);
                if (event.lifecycle)
                    void this.maintain();
            }
            else if (await this.hooks.deliver(config, event))
                this.lastEvent = Date.now();
        }, this.request, this.connect);
        this.client = client;
        client.start();
        this.maintenance ??= setInterval(() => { void this.maintain(); }, 15 * 60_000);
        this.maintenance.unref();
        return client;
    }
    async maintain(force = false) {
        if (!this.config?.active || !this.client || this.busy)
            return;
        this.busy = true;
        try {
            await this.subscriptions.reconcile(this.config, this.client, force);
            if (force || this.config.plugins.some(item => item.removing))
                await this.hooks.sync(this.config, this.client);
            this.failed = undefined;
        }
        catch {
            this.failed = "Could not synchronize notification settings. Check the local account store.";
        }
        finally {
            this.busy = false;
        }
    }
    // A room may be disconnected outside the relay screen.
    accountChanged() { void this.maintain(); }
    status() {
        const config = this.config;
        return {
            available: this.available, state: this.client?.state ?? (config?.domain ? "paused" : "off"),
            name: config?.name, url: config?.domain ? endpoint(config) : undefined,
            command: config?.setup ? manualCommand(this.store.relayDirectory(), config.setup) : undefined,
            accounts: this.available ? this.subscriptions.list(config) : [],
            plugins: this.hooks.list(config),
            pendingRemoval: !!config && (config.watches.some(item => item.removing) || config.plugins.some(item => item.removing)),
            lastEvent: this.lastEvent, lastTest: this.lastTest, issue: this.failed
        };
    }
    async route(method, path, body, params, signal) {
        if (method === "GET" && !path)
            return this.status();
        if (method === "GET" && path === "/events")
            return this.updates.events(params.get("since"), signal);
        if (!this.available)
            throw new RelayError("Private Microsoft accounts are unavailable on this build.", 409);
        if (this.busy)
            throw new RelayError("An update is in progress. Try again shortly.", 409);
        if (this.failed && !this.config)
            throw new RelayError(this.failed, 409);
        if (method !== "POST")
            throw new RelayError("Unknown relay operation.", 404);
        this.busy = true;
        try {
            const input = await body();
            if (this.stop.signal.aborted)
                throw new RelayError("Desktop is closing.", 503);
            await this.apply(path, input);
            return this.status();
        }
        catch (error) {
            if (error instanceof RelayError)
                throw error;
            throw new RelayError(issue(error), 502);
        }
        finally {
            this.busy = false;
        }
    }
    async apply(path, input) {
        if (path === "/prepare" || path === "/deploy") {
            const config = this.config ?? newConfig();
            if (config.domain)
                throw new RelayError("A Worker is already configured.", 409);
            this.store.writeRelay(config);
            this.config = config;
            if (path === "/prepare") {
                config.setup ??= prepareManual(this.store.relayDirectory(), config);
                this.store.writeRelay(config);
                return;
            }
            await provision(config, input, this.request, this.stop.signal, domain => {
                config.domain = domain;
                this.store.writeRelay(config);
            });
            return this.activate(config);
        }
        const config = this.config;
        if (!config)
            throw new RelayError("Set up your personal Worker first.", 409);
        if (path === "/connect" && !config.active) {
            const domain = config.domain ?? manualDomain(input, config);
            // Do not permanently bind a mistyped URL. The public host must prove it serves the protocol.
            const candidate = { ...config, domain };
            const probe = new RelayClient(candidate, async () => { }, this.request);
            try {
                await probe.verify();
            }
            finally {
                probe.close();
            }
            config.domain = domain;
            return this.activate(config);
        }
        if (path === "/reset" && !config.active && !config.watches.length && !config.plugins.length) {
            if (config.setup)
                removeManualSecret(this.store.relayDirectory(), config);
            this.store.removeRelay();
            this.config = undefined;
            this.lastEvent = this.lastTest = undefined;
            return;
        }
        const client = this.client;
        if (!client)
            throw new RelayError("Connect your personal Worker first.", 409);
        if (path === "/plugin")
            return this.hooks.change(config, client, input);
        if (path === "/watch") {
            const parsed = selection.safeParse(input);
            if (!parsed.success)
                throw new RelayError("Select a connected Microsoft account.");
            return this.subscriptions.change(config, client, parsed.data, parsed.data.enabled);
        }
        if (path === "/test") {
            await client.test();
            this.lastTest = Date.now();
            await this.hooks.sync(config, client);
            return this.subscriptions.reconcile(config, client, true);
        }
        if (path === "/disconnect") {
            if (config.watches.length || config.plugins.length)
                throw new RelayError("Turn off all sources and finish removing subscriptions first.", 409);
            this.client = undefined;
            client.close();
            clearInterval(this.maintenance);
            this.maintenance = undefined;
            config.active = false;
            this.store.writeRelay(config);
            return;
        }
        throw new RelayError("Unknown relay operation.", 404);
    }
    async activate(config) {
        if (this.stop.signal.aborted)
            throw new RelayError("Desktop is closing.", 503);
        if (config.setup)
            removeManualSecret(this.store.relayDirectory(), config);
        config.active = true;
        this.store.writeRelay(config);
        const client = this.open(config);
        await client.test();
        this.lastTest = Date.now();
    }
    close() {
        this.stop.abort();
        clearInterval(this.maintenance);
        this.client?.close();
        this.updates.close();
    }
}
