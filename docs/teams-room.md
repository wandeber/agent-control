# Microsoft Teams room

Open **Teams** from the desktop sidebar or its room in Building and Offices. The widget shows the chat or channel alongside the sender, the full text of the latest pending messages, and any available image previews. Open **Teams widget settings** to show 1–30 items, starting at 10. The checkmark marks one item seen on this computer and brings the next pending item into view. The double checkmark in the header marks the entire currently loaded pending feed seen, including items below the display limit. The Teams room retains recent message history. These controls store acknowledgments locally and leave Teams read receipts untouched.

**Messages** shows up to 50 recent messages per connection across the first five chats returned by that source. Direct Microsoft accounts request those chats by their latest message time. Teams MCP 0.8.0 returns the chat list without that ordering. **Mentions** shows up to five recent mentions indexed by Microsoft Search, which can lag behind Teams and sometimes provides only an excerpt. Switch connections to see a single account.

Both sources can show hosted chat images. Channel mention previews depend on the source's existing permissions and data. Microsoft-hosted raster images have a 2 MiB limit per preview and a bounded download budget per refresh. File attachments are identified by their reported names when available. External image URLs, file URLs and sender-supplied HTML are not rendered or fetched. The room keeps message text and previews in memory.

The main desktop window checks both connection types every 15 minutes and refreshes connected sources when you return to the window after a minute. Direct Microsoft accounts can also opt into chat message [Live updates](personal-relay.md). Use the refresh button for an on-demand check. A confirmed Teams read removes a message from the widget and the unread count. Direct Microsoft accounts use the signed-in user's chat read timestamp when Graph supplies it. With an unknown read state, a newly observed message can still contribute to the count until seen. The bell enables a sound for later activity. [Microsoft Graph chat viewpoint](https://learn.microsoft.com/en-us/graph/api/resources/chatviewpoint?view=graph-rest-1.0)

## Existing local connection

Create `rooms/teams.json` under your Agent Control home. The desktop room displays the full path in **Connections**. The app reads this file when refreshing the room and starts each explicitly configured local stdio connector. A separate connection may use a separate account cache.

Example for an existing local installation of `@floriscornel/teams-mcp` 0.8.0 with a previously authorized read-only account:

```json
{
  "version": 1,
  "connections": [
    {
      "id": "work",
      "label": "Work",
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/teams-mcp/dist/index.js"],
      "accountHome": "/absolute/path/to/existing-account-cache-directory"
    }
  ]
}
```

Use a trusted executable and absolute paths. The optional `accountHome` lets the MCP find the account cache it already owns. The app does not load or copy the MCP's credential files. The pinned compatible MCP binds to the first authorized account in its cache, so use one cache directory per account. The room requests read-only mode and checks the tool catalog before calling the source. It reads through `auth_status`, `list_chats`, `get_chat_messages`, and `get_my_mentions`. It can also use `list_channels` and `download_message_hosted_content` for channel mentions. The configured MCP can contact Microsoft on behalf of its existing account.

Teams MCP 0.8.0 omits the read timestamp from `list_chats`. When `search_messages` is available, Agent Control checks up to 50 `IsRead:true` and 50 `IsRead:false` hits per connection against the exact chat or channel and message ID in the loaded feed. The search index can lag or omit recent messages. Absent or conflicting hits leave read state unknown. While an item remains in the current feed, a confirmed read still applies across missing observations and a subsequent explicit unread result can bring it back. [Microsoft Search for Teams messages](https://learn.microsoft.com/en-us/graph/search-concept-chat-messages)

Use your own dedicated process for this room. The `work-reporting` Codex wrapper `run-teams-mcp.sh` removes a shared named Docker container on startup, so the room rejects it. A locally installed stdio executable or an explicitly configured independent Docker process can provide the compatible catalog. No connector is installed, launched, or authenticated automatically from your Codex configuration.

## Microsoft sign-in

Choose **Connections → Add Microsoft account**. Enter the application (client) ID for an approved Microsoft Entra public client and the directory (tenant) ID for a single-tenant registration. The blank tenant field uses `organizations` with a multitenant registration. The app must allow public client flows and have delegated Microsoft Graph `Chat.Read` and `User.Read` permissions. The desktop app uses Microsoft device sign-in with `offline_access` for renewal. Tenant policy can require consent or block the flow. This Graph integration uses the public Microsoft cloud and supports work or school accounts. Personal Teams accounts and national cloud endpoints are outside this first version.

Complete each sign-in in Microsoft's browser page and select the intended account. Repeat the flow to add another. Agent Control keeps refresh credentials in its owner-only local credential store on macOS and shows the signed-in account on its connection. Disconnect removes that connection's local credential. Microsoft sign-in is unavailable in the Windows build until the app has a supported private provider credential store. Windows can still use a configured local source.

[Microsoft identity platform device sign-in](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code) · [Microsoft Graph chat permissions](https://learn.microsoft.com/en-us/graph/api/chat-list-messages?view=graph-rest-1.0) · [Microsoft Teams message search](https://learn.microsoft.com/en-us/graph/search-concept-chat-messages)
