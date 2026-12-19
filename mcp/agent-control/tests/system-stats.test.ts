import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { startControlServer } from "../src/control-server.js";
import type { SystemSnapshot } from "../src/rooms/system-stats.js";

it("serves bounded host metrics only to the local desktop console", async () => {
  const directory = mkdtempSync(join(tmpdir(), "system-room-"));
  vi.stubEnv("AGENT_CONTROL_HOME", directory);
  vi.stubEnv("AGENT_CONTROL_DB", join(directory, "state.sqlite"));
  const origin = "http://localhost:43991";
  const desktop = await startControlServer({ host: "localhost", port: 0, desktop: true, uiOrigin: origin });
  const url = `http://localhost:${(desktop.server.address() as AddressInfo).port}/api/control/rooms/system`;
  try {
    expect((await fetch(url, { headers: { origin: "https://example.test" } })).status).toBe(403);
    expect((await fetch(url, { method: "POST", headers: { origin } })).status).toBe(405);

    const response = await fetch(url, { headers: { origin } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const data = await response.json() as SystemSnapshot;
    expect(data).toMatchObject({ cpuPercent: expect.any(Number), ram: expect.any(Object), disk: expect.any(Object) });
    expect(data.cpuPercent).toBeGreaterThanOrEqual(0);
    expect(data.cpuPercent).toBeLessThanOrEqual(100);
    for (const capacity of [data.ram!, data.disk!]) {
      expect(capacity.totalBytes).toBeGreaterThan(0);
      expect(capacity.availableBytes).toBeGreaterThanOrEqual(0);
      expect(capacity.availableBytes).toBeLessThanOrEqual(capacity.totalBytes);
    }
  } finally {
    await desktop.close();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});
