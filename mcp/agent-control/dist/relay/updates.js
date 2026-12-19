import { randomUUID } from "node:crypto";
import { RelayError } from "./types.js";
// Only revision counters cross the desktop API. A sleeping webview can miss a
// long poll without losing the information that its local snapshot is stale.
export class RoomUpdates {
    invalidate;
    epoch = randomUUID();
    revisions = { mail: 0, calendar: 0, teams: 0 };
    waiters = new Set();
    timer;
    pending = new Set();
    constructor(invalidate) {
        this.invalidate = invalidate;
    }
    changed(service) {
        this.pending.add(service);
        if (this.timer)
            return;
        this.timer = setTimeout(() => {
            this.timer = undefined;
            for (const room of this.pending) {
                this.invalidate(room);
                this.revisions[room]++;
            }
            this.pending.clear();
            for (const wake of this.waiters)
                wake();
        }, 750);
        this.timer.unref();
    }
    close() {
        clearTimeout(this.timer);
        for (const wake of this.waiters)
            wake();
    }
    get cursor() { return this.epoch + ":" + Object.values(this.revisions).join(":"); }
    async events(since, signal) {
        if (since === this.cursor && !signal?.aborted) {
            if (this.waiters.size >= 8)
                throw new RelayError("Too many live update listeners.", 429);
            await new Promise(resolve => {
                const wake = () => {
                    clearTimeout(timer);
                    this.waiters.delete(wake);
                    signal?.removeEventListener("abort", wake);
                    resolve();
                };
                const timer = setTimeout(wake, 25000);
                timer.unref();
                this.waiters.add(wake);
                signal?.addEventListener("abort", wake, { once: true });
            });
        }
        return { cursor: this.cursor, revisions: { ...this.revisions } };
    }
}
