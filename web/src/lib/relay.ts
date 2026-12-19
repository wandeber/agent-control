import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { RelayStatus, Service } from "../../../mcp/agent-control/src/relay/types";
import { roomRequest } from "./room-request";

const queryKey = ["desktop", "personal-relay"] as const;
const keys = { mail: "mail-room", calendar: "calendar", teams: "teams-room" };
type Changes = { cursor: string; revisions: Record<Service, number> };

export function useRelay(enabled: boolean, open: boolean) {
  const cache = useQueryClient();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const query = useQuery({ queryKey, enabled, retry: false, refetchOnWindowFocus: false,
    queryFn: ({ signal }) => roomRequest<RelayStatus>("relay", "", "GET", undefined, signal),
    refetchInterval: query => open && !busy ? 5000 : query.state.status === "error" ? 30000 : false });
  useEffect(() => {
    if (enabled && open) void cache.invalidateQueries({ queryKey });
  }, [open, enabled, cache]);
  const listen = enabled && !!query.data?.url && query.data.state !== "paused";
  useEffect(() => {
    if (!listen) return;
    const stop = new AbortController();
    let last: Changes | undefined;
    let timer: ReturnType<typeof setTimeout>;
    async function watch() {
      try {
        const path = last ? "/events?since=" + encodeURIComponent(last.cursor) : "/events";
        const update = await roomRequest<Changes>("relay", path, "GET", undefined, stop.signal);
        if (stop.signal.aborted) return;
        for (const room of Object.keys(keys) as Service[]) {
          if (update.revisions[room] !== (last?.revisions[room] ?? 0))
            void cache.invalidateQueries({ queryKey: ["desktop", keys[room]] });
        }
        last = update;
        void watch();
      } catch {
        if (!stop.signal.aborted) timer = setTimeout(() => { void watch(); }, 5000);
      }
    }
    void watch();
    return () => { stop.abort(); clearTimeout(timer); };
  }, [cache, listen]);

  // Keep the one-use deployment token out of the query/mutation cache.
  async function run(action: "deploy" | "prepare" | "connect" | "test" | "disconnect" | "reset" | "watch" | "plugin", data?: object) {
    if (pending.current) return;
    pending.current = true;
    setBusy(action);
    setError("");
    try {
      const current = await roomRequest<RelayStatus>("relay", "/" + action, "POST", data);
      await cache.cancelQueries({ queryKey });
      cache.setQueryData(queryKey, current);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The operation could not finish.");
      void cache.invalidateQueries({ queryKey });
    } finally { pending.current = false; setBusy(""); }
  }
  return { query, busy, error, run };
}
export type RelayState = ReturnType<typeof useRelay>;
export type { RelayStatus, Service };
