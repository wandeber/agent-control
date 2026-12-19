# Calendar

Open **Calendar** from the desktop sidebar or the clock widget. The widget opens today. In **My calendars**, select the calendars to display. The first visit starts with an empty selection. Use **Day**, **Week** and **Month** to change the view, the arrows to move by that interval and **Today** to return. Open an event to see its time, calendar and location.

## Connections

- **On this Mac**. Choose **Connect Mac calendars** to request access through [EventKit](https://developer.apple.com/documentation/eventkit/accessing-the-event-store). macOS requires Full Access to read events. Agent Control reads the list of available calendars and fetches events only for the ones you select. It has no event editing actions. If access is denied, use **System Settings → Privacy & Security → Calendars** and refresh.
- **Microsoft**. Expand **Microsoft accounts** and choose **Use** next to an existing account to check its consent for Calendar. If a separate sign-in is needed, use a public client application configured for device sign-in with delegated `Calendars.ReadBasic`, `User.Read` and `offline_access`. Use the tenant ID for a single tenant, `organizations` for work or school accounts or `common` for a registration that also supports personal accounts. Repeat for additional accounts. The [Microsoft Graph calendar view](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview?view=graph-rest-1.0) provides individual events and recurring occurrences. Disconnecting from Calendar leaves Teams and Mail connected. For [Live updates](personal-relay.md), sign in with **Allow live updates** to request delegated `Calendars.Read`, then enable the account in Live updates.

The desktop service keeps Microsoft credentials in the local private store. The Mac calendar integration requires macOS 14 or later. Direct Microsoft sign-in currently requires Unix file permissions. Neither source is enabled on Windows yet. No calendar endpoint is available in the standalone web console.

## Display and refresh

The calendar uses the computer's time zone. Timed events are converted to local time and all-day events use calendar dates with an exclusive end date. The clock updates every minute. The main window refreshes the visible range every 15 minutes. Outside the calendar screen it requests today's events for the widget. Select refresh to check sooner.

Only the selected calendar IDs and preferred view are saved in the webview. Event data stays in memory. Selecting the same calendar through two connections can show both copies. Select one source for that calendar. A view can include up to 128 selected calendars. Each request covers at most 45 days, up to 5,000 local events and up to 20 pages per Graph list. A warning indicates incomplete results.
