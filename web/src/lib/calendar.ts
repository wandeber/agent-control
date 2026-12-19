import type { CalendarEvent } from "../../../mcp/agent-control/src/rooms/calendar-types";
export type { CalendarAccount, CalendarEvent, CalendarSnapshot } from "../../../mcp/agent-control/src/rooms/calendar-types";
export type CalendarView = "day" | "week" | "month";

const pad = (value: number) => String(value).padStart(2, "0");
export const dateKey = (date: Date) => [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
export const timeLabel = (date: Date) => pad(date.getHours()) + ":" + pad(date.getMinutes());
export const localDay = (date: Date, offset = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
export const minuteOfDay = (date: Date) => date.getHours() * 60 + date.getMinutes();
export const monday = (date: Date) => localDay(date, -((date.getDay() + 6) % 7));
export const dayLabel = (date: Date, options: Intl.DateTimeFormatOptions) => date.toLocaleDateString("en-GB", options);
export function shift(date: Date, view: CalendarView, delta: number) {
  if (view !== "month") return localDay(date, delta * (view === "day" ? 1 : 7));
  const last = new Date(date.getFullYear(), date.getMonth() + delta + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() + delta, Math.min(date.getDate(), last));
}

export function visibleDays(date: Date, view: CalendarView) {
  if (view === "day") return [localDay(date)];
  const first = monday(view === "month" ? new Date(date.getFullYear(), date.getMonth(), 1) : date);
  const end = view === "month" ? new Date(date.getFullYear(), date.getMonth() + 1, 1) : localDay(first, 7);
  const days = [];
  for (let day = first; day < end || days.length % 7; day = localDay(day, 1)) days.push(day);
  return days;
}

export function eventsOn(events: CalendarEvent[], day: Date) {
  const key = dateKey(day);
  const start = localDay(day).getTime();
  const end = localDay(day, 1).getTime();
  return events.filter(item => {
    if (item.allDay) return item.start <= key && item.end > key;
    const time = Date.parse(item.start);
    return time < end && Math.max(Date.parse(item.end), time + 1) > start;
  }).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
}

export function timedLayout(items: CalendarEvent[], day: Date) {
  const begin = localDay(day);
  const end = localDay(day, 1);
  const layout = items.filter(item => !item.allDay).map(item => {
    const start = new Date(item.start);
    const finish = new Date(item.end);
    const top = start < begin ? 0 : minuteOfDay(start);
    const bottom = finish >= end ? 1440 : minuteOfDay(finish);
    return { item, top, bottom: Math.min(1440, Math.max(top + 23, bottom)), column: 0, columns: 1 };
  }).sort((a, b) => a.top - b.top || b.bottom - a.bottom);
  // Overlaps share a column count only for their connected time span.
  const ends: number[] = [];
  let first = 0;
  let latest = 0;
  for (const [index, slot] of layout.entries()) {
    if (slot.top >= latest) {
      for (let i = first; i < index; i++) layout[i].columns = ends.length;
      first = index;
      ends.length = 0;
    }
    const free = ends.findIndex(value => value <= slot.top);
    slot.column = free < 0 ? ends.length : free;
    ends[slot.column] = slot.bottom;
    latest = Math.max(latest, slot.bottom);
  }
  for (let i = first; i < layout.length; i++) layout[i].columns = ends.length;
  return layout;
}
