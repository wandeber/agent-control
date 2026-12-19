import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { LocalCredentialStore } from "../src/core/local-credential-store.js";
import { MailRoom } from "../src/rooms/mail-room.js";
import { MicrosoftAccountLinks, MicrosoftAccounts } from "../src/rooms/microsoft-accounts.js";
import type { DeviceSignIn } from "../src/rooms/types.js";
import type { MailSnapshot } from "../src/rooms/mail-types.js";

const tenant = "organizations";
const clientId = "d84143d5-62c0-4b9d-991d-ffaf28deed7b";
const deviceCode = { user_code: "SAMPLE", device_code: "fixture", verification_uri: "https://login.microsoft.com/device",
  expires_in: 600, interval: 5 };
const token = { access_token: "fixture-access", refresh_token: "fixture-refresh", expires_in: 3600, scope: "Mail.Read User.Read" };
const fixture = { id: "a".repeat(64), label: "person@example.test", clientId, tenant, userId: "owner", refreshToken: "fixture" };

function useStore() {
  const root = mkdtempSync(join(tmpdir(), "microsoft-reuse-"));
  const store = new LocalCredentialStore({ getBridgeGrant: () => null, getOrchestratorAction: () => null }, join(root, "credentials"));
  return { store, close: () => rmSync(root, { force: true, recursive: true }) };
}

it.skipIf(process.platform === "win32")("suggests the local Teams identity and rejects a different Microsoft account during sign-in", async () => {
  const { store, close } = useStore();
  const links = new MicrosoftAccountLinks(store, async () => [{ id: "local:teams", label: fixture.label }]);
  let now = Date.now();
  const request: typeof fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/devicecode")) return Response.json(deviceCode);
    if (url.pathname.endsWith("/token")) return Response.json(token);
    return Response.json({ id: "someone-else", userPrincipalName: "other@example.test" });
  };
  const accounts = new MicrosoftAccounts(store, request, () => now, links);
  try {
    expect(await accounts.route("mail", "GET", "/available", async () => undefined)).toEqual([
      { id: "local:teams", label: fixture.label, kind: "local-teams", sources: ["teams"] }
    ]);
    const result = await accounts.route("mail", "POST", "/sign-in", async () => ({ clientId, tenant, localAccountId: "local:teams" })) as DeviceSignIn;
    expect(result.verificationUrl).toBe("https://login.microsoft.com/device");
    now += 5_000;
    await expect(accounts.route("mail", "POST", "/sign-in/" + result.id, async () => undefined)).rejects.toMatchObject({ status: 409 });
    expect(accounts.list("mail")).toEqual([]);
  } finally { accounts.close(); close(); }
});

it.skipIf(process.platform === "win32")("disables one Microsoft Inbox without removing its grant or disabling the others", async () => {
  const { store, close } = useStore();
  const second = { ...fixture, id: "b".repeat(64), label: "other@example.test", userId: "other" };
  const reads: string[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/token")) {
      const session = (init!.body as URLSearchParams).get("refresh_token");
      return Response.json({ ...token, access_token: "access:" + session, refresh_token: session });
    }
    reads.push(new Headers(init?.headers).get("Authorization")!);
    return Response.json({ value: [] });
  };
  const accounts = new MicrosoftAccounts(store, request);
  const mail = new MailRoom(accounts, { localAvailable: false });
  try {
    store.forMicrosoft("mail").writeTeamsAccount(fixture);
    store.forMicrosoft("mail").writeTeamsAccount({ ...second, refreshToken: "second" });
    const toggle = (enabled: boolean) => mail.route("POST", "/connections/" + fixture.id + "/enabled", async () => ({ enabled }));
    const snapshot = () => mail.route("GET", "", async () => undefined) as Promise<MailSnapshot>;
    await toggle(false);
    expect((await snapshot()).connections).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: fixture.label, enabled: false, messages: [] }),
      expect.objectContaining({ label: second.label, status: "ready" })
    ]));
    expect(reads).toEqual(["Bearer access:second"]);
    await toggle(true);
    expect((await snapshot()).connections).toHaveLength(2);
    expect(reads).toContain("Bearer access:fixture");
  } finally { mail.close(); accounts.close(); close(); }
});
