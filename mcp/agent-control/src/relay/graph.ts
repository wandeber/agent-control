import { z } from "zod";
import { RelayError, type Service } from "./types.js";

export type SubscriptionChange =
  | { action: "create"; url: string; secret: string }
  | { action: "renew" | "remove"; id: string };

const subscription = z.object({ id: z.string().uuid(), expirationDateTime: z.string().datetime({ offset: true }) });
const base = "https://graph.microsoft.com/v1.0/subscriptions";

// This client can only manage metadata-only subscriptions to the signed-in user's room.
export async function manageSubscription(request: typeof fetch, signal: AbortSignal, token: string,
  service: Service, userId: string, change: SubscriptionChange) {
  const expiry = new Date(Date.now() + 2 * 24 * 3600_000).toISOString();
  const resource = service === "teams" ? "users/" + encodeURIComponent(userId) + "/chats/getAllMessages" :
    service === "mail" ? "me/mailFolders('Inbox')/messages" : "me/events";
  const method = change.action === "create" ? "POST" : change.action === "renew" ? "PATCH" : "DELETE";
  const url = change.action === "create" ? base : base + "/" + z.string().uuid().parse(change.id);
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const body = change.action === "create" ? {
    resource, expirationDateTime: expiry, changeType: service === "teams" ? "created,updated" : "created,updated,deleted",
    notificationUrl: change.url, lifecycleNotificationUrl: change.url, clientState: change.secret,
    includeResourceData: false
  } : change.action === "renew" ? { expirationDateTime: expiry } : undefined;
  const response = await request(url, { method, headers, signal, redirect: "error", body: JSON.stringify(body) });
  if (change.action === "remove" && (response.ok || response.status === 404)) return;
  if (change.action === "renew" && response.status === 404) return;
  if (response.status === 409 && change.action === "create") {
    // A previous POST can succeed just before the laptop loses its network.
    // Only recover this exact callback. Never take over another app's subscription.
    const owned = await request(base, { signal, headers, redirect: "error" });
    if (owned.ok) {
      const result = await owned.json() as { value: { notificationUrl: string; resource: string }[] };
      const found = result.value.filter(item => item.notificationUrl === change.url && item.resource === resource);
      if (found.length === 1) return subscription.parse(found[0]);
    }
    throw new RelayError("Microsoft already has a subscription for this resource. Check your Entra application.", 409);
  }
  if (!response.ok) throw new RelayError(
    [401, 403].includes(response.status) ? "Microsoft declined notification access. Check consent for this account." :
    response.status === 429 ? "Microsoft is throttling subscriptions. Will retry automatically." :
    "Microsoft could not register notifications (HTTP " + response.status + "). Check the Worker and account permissions.", 502);
  const result = subscription.parse(await response.json());
  if (change.action === "renew" && change.id !== result.id) throw new RelayError("Microsoft returned an unexpected subscription.", 502);
  return result;
}
