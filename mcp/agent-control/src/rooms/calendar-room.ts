import type { CalendarAccount, CalendarEvent, CalendarSnapshot, CalendarSource } from "./calendar-types.js";
import { z } from "zod";
import { GRAPH, MicrosoftError, type MicrosoftAccounts } from "./microsoft-accounts.js";
import { fields, list, string } from "./teams-content.js";

export const CALENDAR_ROOM_ROUTE = "/api/control/rooms/calendar";

type LocalQuery = { ids: string[]; from: number; to: number; requestAccess: boolean };
export type LocalCalendar = (query: LocalQuery) => Promise<{
  status: CalendarSnapshot["local"];
  calendars?: (CalendarSource & { account: string; source: string })[];
  events?: CalendarEvent[];
  partial?: boolean;
}>;
const query = z.object({
  ids: z.array(z.string().min(1).max(2048)).max(128),
  from: z.number().int().min(-8640000000000000).max(8640000000000000),
  to: z.number().int().min(-8640000000000000).max(8640000000000000)
}).strict().refine(value => value.to > value.from && value.to - value.from <= 45 * 86400000);
type Query = z.infer<typeof query>;

export class CalendarRoom {
  constructor(private readonly accounts: MicrosoftAccounts, private readonly local?: LocalCalendar) {}

  async route(method: string | undefined, path: string, body: () => Promise<unknown>) {
    if (method === "POST" && path === "/access") {
      if (!this.local) throw new MicrosoftError("System calendars are unavailable.", 409);
      const { status } = await this.local({ requestAccess: true, ids: [], from: 0, to: 0 });
      return { status };
    }
    if (method === "POST" && path === "") {
      const parsed = query.safeParse(await body());
      if (!parsed.success) throw new MicrosoftError("Choose a valid calendar range and selection.", 400);
      return this.read(parsed.data);
    }
    return this.accounts.route("calendar", method, path, body);
  }

  private async read(range: Query) {
    const snapshot: CalendarSnapshot = { local: "unsupported", microsoft: this.accounts.available, accounts: [], events: [], warnings: [] };
    const selected = new Set(range.ids);
    const system = this.local?.({ ...range, requestAccess: false,
      ids: range.ids.filter(id => id.startsWith("apple:")).map(id => id.slice(6)) }).then(data => {
      snapshot.local = data.status;
      if (data.status !== "ready") return;
      const accounts = new Map<string, CalendarAccount>();
      const allowed = new Set<string>();
      for (const calendar of data.calendars ?? []) {
        const id = "apple:" + calendar.account;
        const item: CalendarAccount = accounts.get(id) ?? { id, provider: "apple", label: calendar.source, calendars: [] };
        const key = "apple:" + calendar.id;
        item.calendars.push({ id: key, label: calendar.label });
        if (selected.has(key)) allowed.add(key);
        accounts.set(id, item);
      }
      snapshot.accounts.push(...accounts.values());
      for (const event of data.events ?? []) {
        const calendarId = "apple:" + event.calendarId;
        if (allowed.has(calendarId)) snapshot.events.push({ ...event, calendarId });
      }
      if (data.partial) snapshot.warnings.push("Too many local events. Try a shorter range.");
    }).catch(() => { snapshot.local = "unavailable"; });
    try {
      const connections = this.accounts.list("calendar");
      const graph = await Promise.all(connections.map(item => this.microsoft(item, range, selected)));
      await system;
      for (const { account, events } of graph) {
        snapshot.accounts.push(account);
        snapshot.events.push(...events);
      }
    } catch {
      await system;
      snapshot.warnings.push("Unable to read Microsoft connections.");
    }
    return snapshot;
  }

  private async microsoft(source: CalendarSource, range: Query, selected: Set<string>) {
    const account: CalendarAccount = { ...source, provider: "microsoft", calendars: [] };
    const events: CalendarEvent[] = [];
    try {
      const calendars = await this.pages(source.id, "/me/calendars?$select=id,name&$top=100");
      for (const calendar of calendars) {
        const id = string(calendar.id);
        if (!id) continue;
        const calendarId = "ms:" + source.id + ":" + id;
        account.calendars.push({ id: calendarId, label: string(calendar.name) || "Calendar" });
        if (!selected.has(calendarId)) continue;
        const params = new URLSearchParams({ startDateTime: new Date(range.from).toISOString(),
          endDateTime: new Date(range.to).toISOString(), "$top": "250",
          "$select": "id,subject,start,end,location,isAllDay,isCancelled" });
        try {
          const items = await this.pages(source.id, "/me/calendars/" + encodeURIComponent(id) + "/calendarView?" + params);
          for (const item of items) {
            if (item.isCancelled === true) continue;
            const allDay = item.isAllDay === true;
            const start = graphDate(item.start, allDay);
            const end = graphDate(item.end, allDay);
            if (!start || !end || end < start || !string(item.id)) continue;
            events.push({ id: String(item.id), calendarId, title: string(item.subject) || "Busy", allDay, start, end,
              location: string(fields(item.location).displayName) ?? "" });
          }
        } catch { account.warning = "Some calendars could not be read. Refresh or try a shorter range."; }
      }
    } catch (error) {
      account.warning = error instanceof MicrosoftError && [401, 403].includes(error.status)
        ? "Reconnect with calendar permission." : "Microsoft calendars unavailable.";
    }
    return { account, events };
  }

  private async pages(account: string, first: string) {
    let path = first;
    const entries = [];
    for (let page = 0; page < 20; page++) {
      const value = await this.accounts.get("calendar", account, path, { Prefer: 'outlook.timezone="UTC"' });
      if (!Array.isArray(value.value)) break;
      entries.push(...list(value.value));
      const next = string(value["@odata.nextLink"]);
      if (!next) return entries;
      if (!next.startsWith(GRAPH + first.split("?")[0] + "?")) break;
      path = next.slice(GRAPH.length);
    }
    throw new Error("Incomplete calendar data.");
  }
}

function graphDate(value: unknown, allDay: boolean) {
  const item = fields(value);
  const date = string(item.dateTime);
  if (!date) return;
  if (allDay) return /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : undefined;
  const hasOffset = /(?:Z|[+-]\d\d:\d\d)$/.test(date);
  if (!hasOffset && item.timeZone !== "UTC") return;
  const instant = Date.parse(date.replace(/(\.\d{3})\d+/, "$1") + (hasOffset ? "" : "Z"));
  return Number.isFinite(instant) ? new Date(instant).toISOString() : undefined;
}
