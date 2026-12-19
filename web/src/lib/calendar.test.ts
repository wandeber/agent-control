import { expect, it } from "vitest";
import { dateKey, eventsOn, localDay, shift, timedLayout, visibleDays, type CalendarEvent } from "./calendar";

it("keeps local midnight across the March clock change and clamps January 31 to February", () => {
  const date = new Date(2026, 2, 29);
  expect(visibleDays(date, "week").map(dateKey)).toEqual(["2026-03-23", "2026-03-24", "2026-03-25",
    "2026-03-26", "2026-03-27", "2026-03-28", "2026-03-29"]);
  expect(localDay(date, 1).getHours()).toBe(0);
  expect(dateKey(shift(new Date(2028, 0, 31), "month", 1))).toBe("2028-02-29");
  const month = visibleDays(date, "month");
  expect([dateKey(month[0]), dateKey(month[month.length - 1]), month.length]).toEqual(["2026-02-23", "2026-04-05", 42]);
});

it("spans days without repeating midnight endings and separates overlapping events", () => {
  const day = new Date(2026, 2, 29);
  const event: CalendarEvent = { start: "2026-03-28", end: "2026-03-30", allDay: true,
    calendarId: "x", id: "1", title: "Offsite", location: "" };
  const time = (hour: number) => new Date(2026, 2, 29, hour).toISOString();
  const events = [event, ...[[-1, 0], [-1, 8], [8, 10], [9, 10], [10, 11]].map(([start, end]) =>
    ({ ...event, start: time(start), end: time(end), allDay: false }))];
  const visible = eventsOn(events, day);
  expect(visible).toHaveLength(5);
  expect(visible[0]).toBe(event);
  expect(eventsOn(events, localDay(day, 1))).toEqual([]);
  expect(timedLayout(visible, day).map(item => [item.top, item.column, item.columns])).toEqual([
    [0, 0, 1], [480, 0, 2], [540, 1, 2], [600, 0, 1]
  ]);
});
