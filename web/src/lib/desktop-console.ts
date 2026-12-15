import type { Channel } from "./office";

export type DesktopWindow = "main" | "chat";
export type DesktopConversation = {
  companyId?: string;
  projectId?: string;
  conversationKey?: string;
  channel?: Channel;
};

declare global {
  interface Window {
    __AGENT_CONTROL_DESKTOP__?: DesktopWindow;
    __AGENT_CONTROL_PLATFORM__?: "macos" | "windows";
    __AGENT_CONTROL_VERSION__?: string;
  }
}

export function desktopWindow(): DesktopWindow | undefined {
  const marker = window.__AGENT_CONTROL_DESKTOP__;
  if (marker === "main" || marker === "chat") return marker;
}

export function readDesktopConversation(hash: string): DesktopConversation {
  const params = new URLSearchParams(hash.split("?")[1]);
  const from = params.get("from");
  const to = params.get("to");
  return {
    companyId: params.get("companyId") || undefined,
    projectId: params.get("projectId") ?? undefined,
    conversationKey: params.get("conversationKey") || undefined,
    channel: from && to ? {
      from, to,
      definitionId: params.get("definitionId") || undefined,
      recipientId: params.get("recipientId") || undefined
    } : undefined
  };
}

export function desktopConversationHash({ companyId, projectId, conversationKey, channel }: DesktopConversation) {
  const params = new URLSearchParams();
  if (companyId) params.set("companyId", companyId);
  if (projectId !== undefined) params.set("projectId", projectId);
  if (conversationKey) params.set("conversationKey", conversationKey);
  else if (channel) {
    params.set("from", channel.from);
    params.set("to", channel.to);
    if (channel.definitionId) params.set("definitionId", channel.definitionId);
    if (channel.recipientId) params.set("recipientId", channel.recipientId);
  }
  const query = params.toString();
  return "#/conversations" + (query ? "?" + query : "");
}

export function openDesktopConversation(target: DesktopConversation) {
  if (desktopWindow() !== "main" || !target.conversationKey) return;
  const apiPort = new URLSearchParams(window.location.search).get("apiPort");
  if (!apiPort || !/^\d+$/.test(apiPort)) return;
  const url = new URL("/", window.location.origin);
  url.searchParams.set("apiPort", apiPort);
  url.hash = desktopConversationHash(target);
  window.open(url.toString(), "_blank");
}
