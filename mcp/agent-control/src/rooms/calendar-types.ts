export type CalendarSource = { id: string; label: string };
export type CalendarAccount = CalendarSource & { provider: "apple" | "microsoft"; calendars: CalendarSource[]; warning?: string };
export interface CalendarEvent {
  id: string;
  calendarId: string;
  title: string;
  location: string;
  allDay: boolean;
  // Timed events are instants. All-day dates are floating, with an exclusive end.
  start: string;
  end: string;
}
export interface CalendarSnapshot {
  local: "ready" | "prompt" | "writeOnly" | "denied" | "unavailable" | "unsupported";
  microsoft: boolean;
  accounts: CalendarAccount[];
  events: CalendarEvent[];
  warnings: string[];
}
