import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { RelayError, subdomain, type RelayConfig } from "./types.js";

const wrangler = "npx --yes wrangler@4.173.1";
const login = wrangler + " login";
const publish = wrangler + " deploy --secrets-file relay.secret.json";
export const newConfig = (): RelayConfig => ({
  key: randomBytes(32).toString("hex"), active: false, name: "ac-alerts-" + randomBytes(10).toString("hex"), watches: [], plugins: []
});

function sources() {
  const file = (name: string) => readFileSync(new URL("../../../../relay/" + name, import.meta.url), "utf8");
  return { code: file("worker.mjs"), manifest: JSON.parse(file("wrangler.jsonc")) };
}

export function prepareManual(folder: string, config: RelayConfig) {
  const { code, manifest } = sources();
  const dir = mkdtempSync(join(folder, "install-"));
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text, { flag: "wx", mode: 0o600 });
  write("worker.mjs", code);
  write("wrangler.json", JSON.stringify({ ...manifest, $schema: undefined, name: config.name }, null, 2));
  write(".gitignore", "*\n");
  write("relay.secret.json", JSON.stringify({ RELAY_KEY: config.key }));
  return basename(dir);
}

export function manualCommand(folder: string, setup: string) {
  const dir = join(folder, setup).replaceAll("'", "'\\''");
  return "cd '" + dir + "' && " + login + " && " + publish;
}

export function removeManualSecret(folder: string, config: RelayConfig) {
  if (!config.setup) return;
  const dir = join(folder, config.setup);
  if (existsSync(dir) && lstatSync(dir).isDirectory()) {
    const secret = join(dir, "relay.secret.json");
    if (existsSync(secret)) unlinkSync(secret);
  }
  delete config.setup;
}

export function manualDomain(input: unknown, config: RelayConfig) {
  const url = z.object({ url: z.string().trim().max(250) }).strict().safeParse(input);
  const name = url.success && url.data.url.match(/^https:\/\/([a-z0-9-]+)\.([a-z0-9-]+)\.workers\.dev\/?$/);
  if (!name || name[1] !== config.name || !subdomain.safeParse(name[2]).success)
    throw new RelayError("Paste the HTTPS workers.dev URL printed for " + config.name + ".");
  return name[2];
}

const deployment = z.object({
  accountId: z.string().trim().toLowerCase().regex(/^[0-9a-f]{32}$/),
  token: z.string().trim().regex(/^[a-zA-Z0-9_-]{20,256}$/)
}).strict();

// The account-scoped deployment token is used only here. It never becomes a
// Worker binding, an environment variable or part of the stored connection.
export async function provision(config: RelayConfig, input: unknown, request: typeof fetch, signal: AbortSignal,
  uploaded: (domain: string) => void) {
  const parsed = deployment.safeParse(input);
  if (!parsed.success) throw new RelayError("Check your Cloudflare account ID and API token.");
  const { accountId, token } = parsed.data;
  const script = "/scripts/" + config.name;
  async function call(path: string, method = "GET", body?: FormData | string, allowMissing = false) {
    const res = await request("https://api.cloudflare.com/client/v4/accounts/" + accountId + "/workers" + path, {
      method, redirect: "error", headers: { Authorization: "Bearer " + token,
        ...(typeof body === "string" ? { "Content-Type": "application/json" } : {}) },
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]), body
    });
    if (res.status === 404 && allowMissing) return;
    if (res.status === 401 || res.status === 403) throw new RelayError("Check the account ID and grant Workers Scripts edit access for this account only.", 403);
    const data = await res.json().catch(() => undefined) as { success?: boolean; result?: { subdomain?: string } } | undefined;
    if (path === "/subdomain" && (!res.ok || !data?.result?.subdomain))
      throw new RelayError("Set up your workers.dev subdomain in Cloudflare Workers & Pages, then try again.", 409);
    if (!res.ok || !data?.success) throw new RelayError("Cloudflare could not complete " +
      (path.endsWith("/subdomain") ? "workers.dev activation. Enable it for this Worker in Cloudflare and reconnect." :
        "Worker setup (HTTP " + res.status + "). Check your Cloudflare permissions and try again."), 502);
    return data;
  }
  const { code, manifest } = sources();
  const domain = subdomain.parse((await call("/subdomain"))?.result?.subdomain);
  if (await call(script + "/script-settings", "GET", undefined, true))
    throw new RelayError("This Worker name is already in use. No code was overwritten. Connect the existing Worker or reset setup.", 409);
  const migration = manifest.migrations[0];
  const form = new FormData();
  form.set("metadata", JSON.stringify({
    main_module: manifest.main, compatibility_date: manifest.compatibility_date, observability: { enabled: false },
    migrations: { new_tag: migration.tag, new_sqlite_classes: migration.new_sqlite_classes },
    bindings: [{ type: "durable_object_namespace", ...manifest.durable_objects.bindings[0] },
      { type: "secret_text", name: "RELAY_KEY", text: config.key }]
  }));
  form.set(manifest.main, new Blob([code], { type: "application/javascript+module" }), manifest.main);
  await call(script, "PUT", form);
  uploaded(domain);
  await call(script + "/subdomain", "POST", JSON.stringify({ enabled: true, previews_enabled: false }));
}
