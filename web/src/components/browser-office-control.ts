import { useCallback, useEffect, useRef, useState } from "react";
import type { OfficeConsoleTarget } from "../../../mcp/agent-control/src/office-console-protocol";
import type { InboxOperation, InboxView } from "../../../mcp/agent-control/src/office-inbox-protocol";
import { controlInbox, type InboxControl } from "./office-inbox-control";
import { controlApiBase } from "@/lib/api";
import { desktopWindow } from "@/lib/desktop-console";
import { shouldTryMcpApp } from "@/lib/mcp-app";
import type { Channel } from "@/lib/office";

type Command = { id: string; expiresAt: number } &
  ({ action: "navigate"; target: OfficeConsoleTarget } | { action: "reload" } | { action: "inbox"; operation: InboxOperation });
type ReloadMarker = Extract<Command, { action: "reload" }> & { office?: OfficeResume };
type Receipt = { id: string; status: "applied" | "unavailable"; message?: string; inbox?: InboxView };
export type OfficeResume = {
  projectId?: string;
  scrollTop: number;
  conversation?: { conversationId?: string; channel?: Channel };
};
export type OfficeIntent =
  | { id: string; expiresAt: number; target: OfficeConsoleTarget; resume?: never }
  | { id: string; expiresAt: number; resume: OfficeResume; target?: never };

const tabKey = "agent-control.browser.tab";
const reloadKey = "agent-control.browser.reload";

function readReloadMarker(raw: string | false | null): ReloadMarker | undefined {
  if (!raw) return;
  try {
    const marker = JSON.parse(raw) as ReloadMarker | null;
    if (marker?.action === "reload" && typeof marker.id === "string" && marker.expiresAt > Date.now()) return marker;
  } catch { /* Stale or incomplete state should not prevent the browser from connecting. */ }
}

export function useBrowserOfficeControl(screen: string | null, openOffice: () => void) {
  const [intent, setIntent] = useState<OfficeIntent>();
  const receipt = useRef<Receipt>(undefined);
  const resume = useRef<(() => OfficeResume) | undefined>(undefined);
  const inbox: InboxControl = useRef(undefined);
  const currentScreen = useRef(screen);
  const documentInstance = useRef<{
    tabId: string; pageId: string;
    restored?: ReloadMarker;
  }>(undefined);
  useEffect(() => { currentScreen.current = screen; }, [screen]);

  const finish = useCallback((id: string, message?: string) => {
    receipt.current = { id, status: message ? "unavailable" : "applied", message };
    setIntent(current => current?.id === id ? undefined : current);
  }, []);

  useEffect(() => {
    if (desktopWindow() === "chat" || shouldTryMcpApp() || location.protocol !== "http:" || location.hostname !== "localhost") return;
    const api = new URL(controlApiBase());
    if (api.protocol !== "http:" || api.hostname !== "localhost") return;
    const path = new URL("/api/control/office-console/poll", api);
    if (!documentInstance.current) {
      const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      // Duplicated tabs can inherit sessionStorage. Reuse an identity only
      // when a browser navigation actually reloaded this document.
      const reloading = navigation?.type === "reload";
      const tabId = (reloading && sessionStorage.getItem(tabKey)) || crypto.randomUUID();
      const raw = reloading && sessionStorage.getItem(reloadKey);
      sessionStorage.setItem(tabKey, tabId);
      sessionStorage.removeItem(reloadKey);
      documentInstance.current = { tabId, pageId: crypto.randomUUID(), restored: readReloadMarker(raw) };
    }
    const { tabId, pageId, restored } = documentInstance.current;
    let active = restored?.id;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let polling = false;
    let leaving = false;
    let missingRoute = false;
    if (restored && restored.expiresAt > Date.now() && restored.office) setIntent({ ...restored, resume: restored.office });

    async function poll() {
      if (abort.signal.aborted || leaving || polling) return;
      clearTimeout(timer);
      polling = true;
      let acknowledge = false;
      try {
        if (!currentScreen.current) return;
        if (restored && !restored.office && restored.expiresAt > Date.now() && receipt.current?.id !== restored.id) {
          // The new document has mounted the persisted fragment route.
          finish(restored.id);
        }
        const visible = document.visibilityState === "visible";
        const sent = visible ? receipt.current : undefined;
        const response = await fetch(path, {
          method: "POST", cache: "no-store", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(2500)]),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tabId, pageId, visible, focused: document.hasFocus(),
            desktop: desktopWindow() === "main" || undefined,
            inboxViewId: currentScreen.current === "office" ? inbox.current?.view_id ?? null : null, receipt: sent })
        });
        if (!response.ok) {
          missingRoute = response.status === 404 || response.status === 405;
          return;
        }
        const { command } = await response.json() as { command?: Command };
        if (sent?.inbox && receipt.current === sent) receipt.current = undefined;
        if (abort.signal.aborted || !command || command.expiresAt <= Date.now()) return;
        if (command.id !== active && document.visibilityState === "visible") {
          active = command.id;
          if (command.action === "inbox") {
            try {
              const view = await controlInbox(inbox, command.operation, command.expiresAt);
              receipt.current = { id: active, status: "applied", inbox: view };
            } catch (error) {
              receipt.current = { id: active, status: "unavailable", message: error instanceof Error ? error.message.slice(0, 512) : "Inbox unavailable." };
            }
            acknowledge = true;
          } else if (command.action === "reload") {
            sessionStorage.setItem(reloadKey, JSON.stringify({
              ...command, office: currentScreen.current === "office" ? resume.current?.() : undefined
            }));
            leaving = true;
            location.reload();
          } else {
            openOffice();
            setIntent(command);
          }
        }
      } catch {
        // The API process may restart independently of the console.
      } finally {
        polling = false;
        if (!abort.signal.aborted && !leaving) timer = setTimeout(poll, acknowledge ? 0 : missingRoute ? 5000 : 800);
      }
    }

    const wake = () => { void poll(); };
    const hide = () => { leaving = true; clearTimeout(timer); };
    const show = () => { leaving = false; wake(); };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("blur", wake);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    void poll();
    return () => {
      abort.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("blur", wake);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
    };
  }, [finish, openOffice]);

  return { intent, finish, resume, inbox };
}

export type BrowserOfficeControl = ReturnType<typeof useBrowserOfficeControl>;
