import { randomUUID } from "node:crypto";
import { RelayError, type Service } from "./types.js";

// Only revision counters cross the desktop API. A sleeping webview can miss a
// long poll without losing the information that its local snapshot is stale.
export class RoomUpdates {
  private readonly epoch = randomUUID();
  private readonly revisions = { mail: 0, calendar: 0, teams: 0 };
  private readonly waiters = new Set<() => void>();
  private timer?: NodeJS.Timeout;
  private readonly pending = new Set<Service>();
  constructor(private readonly invalidate: (service: Service) => void) {}

  changed(service: Service) {
    this.pending.add(service);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      for (const room of this.pending) {
        this.invalidate(room);
        this.revisions[room]++;
      }
      this.pending.clear();
      for (const wake of this.waiters) wake();
    }, 750);
    this.timer.unref();
  }

  close() {
    clearTimeout(this.timer);
    for (const wake of this.waiters) wake();
  }

  private get cursor() { return this.epoch + ":" + Object.values(this.revisions).join(":"); }

  async events(since: string | null, signal?: AbortSignal) {
    if (since === this.cursor && !signal?.aborted) {
      if (this.waiters.size >= 8) throw new RelayError("Too many live update listeners.", 429);
      await new Promise<void>(resolve => {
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
