# Live updates

Open **Live updates** in the main desktop sidebar. All sources keep working on their existing schedules without this feature. The first release uses the same private credential storage as direct Microsoft accounts and is available on macOS. Windows does not yet support that store.

## Where the data goes

One optional Worker in your own Cloudflare account handles notifications for this desktop installation. It has a public HTTPS webhook and one SQLite-backed Durable Object. The desktop opens an outbound secure WebSocket. There are no inbound ports to expose, shared vendor servers, or Agent Control cloud accounts.

Microsoft sends basic notifications to the Worker. These can contain provider identifiers and resource paths. After validating the subscription ID and client state the Worker queues only an opaque route, a delivery ID and, when needed, a lifecycle signal. The desktop fetches message and event content directly from Microsoft. Microsoft access and refresh tokens stay on the desktop. Each integration has its own secret. The desktop management key is stored in the private local credential store and as a Worker secret. The Cloudflare deployment token is used in memory only for the guided deployment.

[Workers Free](https://developers.cloudflare.com/workers/platform/pricing/) supports [SQLite Durable Objects and hibernation](https://developers.cloudflare.com/durable-objects/platform/pricing/). These have account limits. If a free limit is reached, updates can stop until reset. Existing paid plans can incur costs. The app does not change your plan.

## Choose a setup method

**Deploy here** requires no command-line tools. Enable a workers.dev subdomain in your Cloudflare account. Create a short-lived [custom API token](https://dash.cloudflare.com/profile/api-tokens) with Workers Scripts edit permission on just that account. This allows editing other Workers in that account while the token is valid. Enter the account ID and token in the app and choose **Deploy & test**. The app generates a random Worker name, checks for conflicts, uploads the bundled module with its SQLite migration and enables workers.dev. Revoke the deployment token when finished. If activation failed after upload, check the Worker under **Settings → Domains & Routes**, enable workers.dev and retry **Connect & test**.

**Use Terminal** requires [Node.js](https://nodejs.org/en/download) 24 with npm. Select **Prepare local files**, then copy and run the command displayed. It changes into a private directory, downloads a pinned version of Wrangler, opens Cloudflare login and deploys the included module using a separate secret file. Use the same desktop profile throughout. Check the target account before deployment. Wrangler manages its own login independently of Agent Control. Keep the directory private and out of shared folders. Paste the resulting HTTPS workers.dev URL into the app. **Connect & test** verifies the Worker with a random challenge bound to the hostname before transmitting the pairing credential. The temporary secret copy is removed when paired or reset. The original local key remains private.

The [personal-relay skill](../skills/personal-relay/SKILL.md) can guide setup or assist with an authorized deployment. An installed plugin needs to include this skill for it to be discoverable.

## Turn on individual sources

Only enable the accounts you want. The switches register and renew subscriptions from this device. No account is automatically opted in.

| Source | What triggers a refresh | Required access |
| --- | --- | --- |
| [Teams](teams-room.md) | Messages in the signed-in user's chats | Work or school account with delegated Chat.Read |
| [Outlook](mail-room.md) | Changes in the signed-in user's Inbox | Direct Microsoft connection with Mail.Read |
| [Calendar](calendar-room.md) | Personal mailbox events, including changes outside the selected view | Sign in with **Allow live updates** for Calendars.Read. Basic calendar sign-in stays at Calendars.ReadBasic |
| [Telegram](telegram-room.md) | Direct TDLib updates when available | No Worker required |
| Apple Mail, local Outlook, Mac calendars and Teams MCP | Periodic refresh | No change to local permissions |

The refresh uses the same local views and account filters. Only selected calendar content loads. A subscription does not expand which chats, messages or events a room displays. Tenant policies and provider limitations can block subscriptions. Check each account for errors. See [Graph subscription permissions](https://learn.microsoft.com/en-us/graph/api/subscription-post-subscriptions?view=graph-rest-1.0), [Outlook notifications](https://learn.microsoft.com/en-us/graph/outlook-change-notifications-overview) and [Graph webhook delivery](https://learn.microsoft.com/en-us/graph/change-notifications-delivery-webhooks).

**Test connection** confirms a matching signal on this device. The last notification timestamp is separate. The device requests a two-day subscription, checks every 15 minutes and renews within six hours of expiry. Closing the app for longer can leave a gap. It reconnects, reconciles subscriptions and refreshes the current room data on startup. The Worker retains up to 128 unacknowledged signals for up to 24 hours. Normal periodic sync remains enabled.

Turn off each source before disconnecting. For immediate removal, do this before signing out of Microsoft. If a grant was already revoked, the Worker route can be deleted while the provider subscription expires. Retry failed cleanup using **Test connection**. **Reset setup** forgets local pairing information. Deleting a Worker and its resources is a separate action in Cloudflare.

## Adding a local plugin

A trusted desktop adapter can implement [NotificationPlugin](../mcp/agent-control/src/relay/plugins.ts) and register in the desktop service's `notificationPlugins` array. Use a unique stable ID for each independently consented source. The user enables it in **Live updates**. Its idempotent `subscribe` receives only its own public webhook URL and HMAC secret. The Worker verifies the signature before queueing anything. The local handler validates its payload and handles redelivery idempotently. Its promise must resolve only after processing or recording the event. Use `unsubscribe` for idempotent provider cleanup.

Prefer notification-only delivery. JSON and raw modes queue the signed payload in the user's Cloudflare account and require explicit opt-in. The [relay protocol](../relay/README.md) defines size limits, signature encoding and retry behavior. An integration using an unsupported third-party signature or handshake needs a reviewed validator in the shared Worker. The service never loads plugin code or executes commands supplied by webhooks.
