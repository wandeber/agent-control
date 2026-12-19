# Agent Control personal relay

The relay runs in the owner's Cloudflare account. Its public HTTPS webhook accepts authenticated notifications while the Agent Control desktop client is offline. The client connects outbound over WSS, receives live and queued events, and performs the provider sync locally. The relay has no provider credentials and sends no outbound provider requests.

The deployable artifact is [worker.mjs](worker.mjs), a standalone ES module. [wrangler.jsonc](wrangler.jsonc) defines the `RELAY` binding to the SQLite-backed `PersonalRelay` Durable Object. One named object serves the installation. SQLite-backed Durable Objects and hibernating WebSockets are supported on Workers Free, subject to the account's plan limits. [Cloudflare Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)

See [Live updates](../docs/personal-relay.md) for desktop setup, privacy, and per-account consent.

## Management and WebSocket API

For manual pairing, a public `GET /v1/pair/{nonce}` returns a Base64 `proof` of HMAC-SHA256 with the decoded key over the UTF-8 string `pair:{hostname}:{nonce}`. The nonce is 32 fresh random bytes encoded in lowercase hex. Verify this proof against the intended hostname before sending any credential.

Set `RELAY_KEY` as a Cloudflare Worker secret. Generate it from 32 random bytes, encoded as 64 lowercase hex characters. Management calls and the WebSocket upgrade must send `Authorization: Bearer <RELAY_KEY>`. Use HTTPS for requests and WSS for the desktop connection.

| Method and path | Success |
| --- | --- |
| `GET /v1/status` | `200` with `{"protocol":1}` |
| `GET /v1/events` with a WebSocket upgrade | `101`, then `{"type":"ready","protocol":1}` and any queued events |
| `POST /v1/test` | `200` with `{"id":"<uuid>"}`. Sends `{"type":"test","id":"<uuid>"}` to active sockets only |
| `PUT /v1/routes/{routeId}` | `204` after registering or replacing the route |
| `DELETE /v1/routes/{routeId}` | `204`, including for an already absent route. Removes any deliveries still queued for that route |

Use an independent, random 16-byte `routeId` encoded as 32 lowercase hex characters and an independent 32-byte `secret` per route encoded as 64 lowercase hex characters. Send the route parameters as a JSON body when registering.

| Field | Values |
| --- | --- |
| `validation` | `microsoft-graph` or `hmac-sha256` |
| `secret` | Route secret as lowercase hex. Graph uses this value as `clientState` |
| `delivery` | `notification`, `json`, or `raw`. Graph supports `notification` |
| `subscriptionId` | Graph subscription ID, when known. Omit for a Graph route awaiting validation and for HMAC routes |

Repeating an identical registration preserves its queued events. A changed registration clears the deliveries from the old configuration. Deleting a route does not cancel its provider subscription.

## Provider callbacks

### Microsoft Graph

1. Register a `microsoft-graph` route with `delivery: "notification"` and leave out `subscriptionId`.
2. Set `https://<worker-host>/hooks/<routeId>` as the Graph `notificationUrl` and use the registered secret as `clientState`. The same URL can serve as `lifecycleNotificationUrl` for resources that support it.
3. Graph sends `POST /hooks/{routeId}?validationToken=…`. The relay returns `200` with the URL-decoded opaque token as plain text with `nosniff`. This works without an open desktop connection and does not create an event.
4. Once Graph returns the subscription ID, register the route again with the same secret and the exact `subscriptionId`. Until then, ordinary delivery returns `503` so Graph can retry.
5. Each delivery must contain a nonempty `value` array. Every item must match the bound `subscriptionId` and `clientState`. The relay queues one hint for the batch and returns `202`.

A Graph event contains `type: "event"`, a relay-generated UUID `id`, and `routeId`. It also carries `lifecycle: true` when a validated item reports `reauthorizationRequired`, `subscriptionRemoved`, or `missed`. The client can reconcile subscriptions and sync using that hint. No Graph body, state, resource data, or incoming headers enter the queue. [Microsoft Graph webhooks](https://learn.microsoft.com/en-us/graph/change-notifications-delivery-webhooks) · [Graph lifecycle notifications](https://learn.microsoft.com/en-us/graph/change-notifications-lifecycle-events)

### Generic signed webhooks

Send a `POST` to `/hooks/{routeId}` with `X-Relay-Signature: sha256=<lowercase hex digest>`. Use HMAC-SHA256, the **decoded bytes** of the registered hex secret, and the exact request body bytes. The route and TLS URL are part of the sender's configuration. A valid delivery queues one event and returns `202`.

The generic event starts with the same `type`, `id`, and `routeId` fields as Graph. With `delivery: "notification"` those are the only fields. With `delivery: "json"` the UTF-8 JSON value is added as `body`. With `delivery: "raw"` the exact body is encoded as standard padded Base64 in `bodyBase64`. No incoming headers or route secrets are copied into events. Use notification mode whenever the client can retrieve the underlying data directly. Keep credentials out of webhook bodies.

## Delivery and limits

- The queue retains up to 128 accepted, unacknowledged events for 24 hours each. When full, it returns `503` for new callbacks and preserves earlier deliveries.
- After `ready`, pending events replay in acceptance order. Connections share one queue. A text frame `{"type":"ack","id":"<uuid>"}` removes the event for all connections. Duplicate or stale acknowledgements have no effect. The client should acknowledge only after handling or durably recording the event.
- Reconnects can repeat a relay event with the same ID. A provider retry can create a new event ID. The desktop should treat notifications as hints and make sync idempotent.
- An installation supports up to 64 routes and four simultaneous sockets. There are limits of 128 accepted webhook batches and 12 test probes per minute across the deployment. Rate-limited requests return `429` with `Retry-After`.
- The request bodies for route registration, generic webhooks, and Graph webhooks are capped at 2 KiB, 16 KiB, and 64 KiB respectively, including streaming requests. Graph batches are capped at 100 items. Query strings and validation tokens are bounded separately.
- Unknown methods or paths return `404`. Invalid management credentials return `401`, webhook authentication failures return `403`, and invalid or oversized bodies return `400` or `413`.

## Local checks

Use Node.js 24 and PNPM to run the functional suite and the packaging check. The suite uses Miniflare/Workerd on localhost, random test secrets, and synthetic callbacks. The Wrangler dry run checks the deployable module and binding without uploading anything.

```sh
pnpm install --frozen-lockfile
pnpm test
WRANGLER_SEND_METRICS=false pnpm check
```
