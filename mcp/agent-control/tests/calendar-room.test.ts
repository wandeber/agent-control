import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { startControlServer } from "../src/control-server.js";
import { LocalCredentialStore } from "../src/core/local-credential-store.js";
import type { CalendarSnapshot } from "../src/rooms/calendar-types.js";
import { CalendarRoom, type LocalCalendar } from "../src/rooms/calendar-room.js";
import { MicrosoftAccounts } from "../src/rooms/microsoft-accounts.js";

const range = { from: Date.parse("2026-03-28T23:00:00Z"), to: Date.parse("2026-03-29T22:00:00Z") };
const sample = { id: "local", allDay: true, title: "Day off", location: "", start: "2026-03-29", end: "2026-03-30" };

it("requires the desktop origin, asks only on explicit action and returns only selected local calendars", async () => {
  const root = mkdtempSync(join(tmpdir(), "calendar-room-"));
  vi.stubEnv("AGENT_CONTROL_HOME", root);
  vi.stubEnv("AGENT_CONTROL_DB", join(root, "db.sqlite"));
  let granted = false;
  const localCalendar: LocalCalendar = async input => {
    if (input.requestAccess) granted = true;
    if (!granted) return { status: "prompt" };
    return { status: "ready", calendars: ["work", "home"].map(id => ({ id, label: "Agenda", account: id, source: id })),
      events: [{ ...sample, calendarId: "work" }, { ...sample, title: "Private", calendarId: "home" }] };
  };
  const origin = "http://localhost:43991";
  const api = await startControlServer({ host: "localhost", port: 0, desktop: true, uiOrigin: origin, localCalendar });
  try {
    const url = "http://localhost:" + (api.server.address() as AddressInfo).port + "/api/control/rooms/calendar";
    const post = (body: object, path = "", site = origin) => fetch(url + path, { method: "POST",
      headers: { origin: site, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await post({}, "/access", "https://example.test")).status).toBe(403);
    const query = { ...range, ids: ["apple:work"] };
    expect(await (await post(query)).json()).toMatchObject({ local: "prompt", events: [] });
    expect(granted).toBe(false);
    expect(await (await post({}, "/access")).json()).toEqual({ status: "ready" });
    const data = await post(query);
    expect(data.headers.get("cache-control")).toBe("no-store");
    const result = await data.json() as CalendarSnapshot;
    expect(result.accounts.map(item => item.label)).toEqual(["work", "home"]);
    expect(result.events).toEqual([{ ...sample, calendarId: "apple:work" }]);
    expect(await (await post({ ...query, ids: [] })).json()).toMatchObject({ events: [] });
    expect((await post({ ...query, from: range.to })).status).toBe(400);
    expect((await post(query, "/events/create")).status).toBe(404);
  } finally {
    await api.close();
    vi.unstubAllEnvs();
    rmSync(root, { force: true, recursive: true });
  }
});

it.skipIf(process.platform === "win32")("requires consent per Microsoft account, reads paged occurrences, and keeps Teams and Mail grants independent", async () => {
  const root = mkdtempSync(join(tmpdir(), "graph-calendar-"));
  const store = new LocalCredentialStore({ getBridgeGrant: () => null, getOrchestratorAction: () => null }, join(root, "credentials"));
  const connection = { id: "c".repeat(64), label: "Studio", tenant: "organizations", clientId: "d84143d5-62c0-4b9d-991d-ffaf28deed7b",
    userId: "owner", refreshToken: "private-refresh" };
  const requests: string[] = [];
  let consent = false;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "login.microsoftonline.com") {
      requests.push((init?.body as URLSearchParams).get("scope")!);
      if (url.pathname.endsWith("/devicecode")) return Response.json({
        user_code: "CAL-TEST", device_code: "private-fixture", verification_uri: "https://microsoft.com/devicelogin",
        expires_in: 600, interval: 5
      });
      return Response.json(consent ? { refresh_token: "calendar-refresh", access_token: "calendar-access", expires_in: 3600, scope: "Calendars.ReadBasic User.Read" }
        : { error: "interaction_required" }, { status: consent ? 200 : 400 });
    }
    requests.push(init?.method + " " + url.pathname);
    if (url.pathname === "/v1.0/me") return Response.json({ id: "owner" });
    if (url.pathname === "/v1.0/me/calendars") return Response.json({ value: [{ id: "a", name: "Design" }, { id: "b", name: "Other" }] });
    const time = { dateTime: "2026-03-29T11:00:00.0000000", timeZone: "UTC" };
    if (url.searchParams.get("page")) return Response.json({ value: [
      { id: "hidden", isCancelled: true, start: time, end: time },
      { id: "occurrence", subject: "Sketch", start: time, end: { ...time, dateTime: "2026-03-29T12:00:00.0000000" } }
    ] });
    return Response.json({ value: [{ id: "x", isAllDay: true, start: time, end: { ...time, dateTime: "2026-03-30T00:00:00" } }],
      "@odata.nextLink": "https://graph.microsoft.com" + url.pathname + "?page=2" });
  };
  const accounts = new MicrosoftAccounts(store, request);
  const calendar = new CalendarRoom(accounts);
  const get = async (ids: string[]) => await calendar.route("POST", "", async () => ({ ...range, ids })) as CalendarSnapshot;
  const link = () => calendar.route("POST", "/link/" + connection.id, async () => ({}));
  try {
    store.writeTeamsAccount(connection);
    expect((await get([])).accounts).toEqual([]);
    expect(requests).toEqual([]);
    expect(await link()).toMatchObject({ status: "consent-required", signIn: { verificationUrl: "https://microsoft.com/devicelogin" } });
    expect(accounts.list("calendar")).toEqual([]);
    consent = true;
    await link();
    const { accounts: sources, events } = await get([]);
    expect(events).toHaveLength(0);
    const target = sources[0].calendars[0].id;
    const agenda = await get([target]);
    expect(agenda.events).toMatchObject([{ allDay: true, start: "2026-03-29", end: "2026-03-30" },
      { title: "Sketch", start: "2026-03-29T11:00:00.000Z" }]);
    expect(requests[0]).toContain("Calendars.ReadBasic");
    expect(requests.filter(item => item.includes("calendarView"))).toEqual(Array(2).fill("GET /v1.0/me/calendars/a/calendarView"));
    expect(JSON.stringify(agenda)).not.toContain("refresh");
    await calendar.route("DELETE", "/connections/" + connection.id, async () => ({}));
    expect((await get([target])).events).toEqual([]);
    expect(accounts.list("mail")).toEqual([]);
    expect(store.listTeamsAccounts()).toEqual([connection]);
  } finally {
    accounts.close();
    rmSync(root, { force: true, recursive: true });
  }
});
