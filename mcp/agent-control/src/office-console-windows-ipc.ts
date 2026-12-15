import { execFile } from "node:child_process";
import { constants, createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import type { RequestListener } from "node:http";
import { createServer, type RequestOptions, type Server } from "node:https";
import { isAbsolute, join } from "node:path";
import type { ConnectionOptions } from "node:tls";

const registryName = "AgentControl-OfficeIPC";
const identity = "agent-control-office";
const keyBytes = 32;
const tlsOptions = {
  minVersion: "TLSv1.3",
  maxVersion: "TLSv1.3",
  ciphers: "TLS_AES_128_GCM_SHA256",
  secureOptions: constants.SSL_OP_NO_TICKET,
} as const;

export type WindowsOfficeEndpoint = {
  type: "windows";
  path: string;
  registration: string;
  key: Buffer;
  stale: boolean;
};

function registryDirectory() {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData || !isAbsolute(localAppData)) throw new Error("Windows LocalAppData is unavailable.");
  return join(localAppData, registryName);
}

function pipePath(name: string, key: Buffer) {
  const suffix = createHash("sha256").update(key).digest("hex").slice(0, 24);
  return `\\\\.\\pipe\\agent-control-office-${name}-${suffix}`;
}

// DPAPI protects the ephemeral keys even if the user's profile has a broader
// file ACL. The registration name, including the database scope, binds the blob
// to this registration. Neither keys nor blobs are placed on a command line.
async function protectKeys(operation: "Protect" | "Unprotect", entries: Record<string, string>, signal?: AbortSignal) {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !isAbsolute(systemRoot)) throw new Error("Windows DPAPI is unavailable.");
  const shell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0");
  const executable = join(shell, "powershell.exe");
  // A keyed object gives PowerShell 5.1 the same input shape for one or many registrations.
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$entries = ConvertFrom-Json -InputObject ([Console]::In.ReadLine())
$result = @{}
foreach ($entry in $entries.PSObject.Properties) {
  try {
    $data = [Convert]::FromBase64String($entry.Value)
    $entropy = [Text.Encoding]::ASCII.GetBytes('agent-control-office:' + $entry.Name)
    $value = [Security.Cryptography.ProtectedData]::${operation}($data, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    $result[$entry.Name] = [Convert]::ToBase64String($value)
  } catch {
    ${operation === "Protect" ? "throw" : "continue"}
  }
}
[Console]::Write((ConvertTo-Json -InputObject $result -Compress))
`;
  const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script];
  return new Promise<Record<string, string>>((resolve, reject) => {
    const child = execFile(executable, args, {
      // Some MCP hosts launch with only SYSTEMROOT and the profile paths.
      env: { ...process.env, windir: systemRoot, PSModulePath: process.env.PSModulePath || join(shell, "Modules") },
      cwd: systemRoot, windowsHide: true, signal, timeout: 20_000, maxBuffer: 128 * 1024,
    }, (error, stdout) => {
      if (error) {
        // Never log stdout, stderr or arguments, which may contain key material.
        if (process.env.AGENT_CONTROL_DESKTOP_TRACE === "1") {
          console.error("Office key protection failed", operation, error.killed ? "timeout" : error.code);
        }
        reject(new Error("Windows DPAPI is unavailable."));
        return;
      }
      try { resolve(JSON.parse(stdout)); }
      catch { reject(new Error("Windows DPAPI returned an invalid response.")); }
    });
    child.stdin?.on("error", () => { /* An early child exit is reported by execFile. */ });
    // A complete line delimits a request even when a host inherits a pipe handle.
    child.stdin?.end(JSON.stringify(entries) + "\n");
  });
}

// Node's named-pipe API does not expose a custom Windows DACL. Use TLS-PSK so
// opening a pipe handle grants neither access to the RPC nor access to its data.
export function createWindowsOfficeListener(key: Buffer, handle: RequestListener): Server {
  const listener = createServer({
    ...tlsOptions,
    handshakeTimeout: 2_000,
    pskCallback: (_socket, receivedIdentity) => receivedIdentity === identity ? key : null,
  }, handle);
  listener.maxConnections = 128;
  listener.on("tlsClientError", (_error, socket) => socket.destroy());
  return listener;
}

export function windowsOfficeClientOptions(key: Buffer): RequestOptions & Pick<ConnectionOptions, "pskCallback"> {
  return {
    ...tlsOptions,
    // Authenticate with the registration key only. A trusted CA certificate
    // must not allow an unrelated local server to pass the handshake.
    ca: [],
    rejectUnauthorized: true,
    checkServerIdentity: () => undefined,
    pskCallback: () => ({ identity, psk: key }),
  };
}

export async function listenWindowsOfficeConsole(scope: string, handle: RequestListener) {
  const directory = registryDirectory();
  mkdirSync(directory, { recursive: true });
  if (!lstatSync(directory).isDirectory()) throw new Error("The Office console registry must be a directory.");
  const name = `${scope}-${randomBytes(12).toString("hex")}`;
  const key = randomBytes(keyBytes);
  const protectedKeys = await protectKeys("Protect", { [name]: key.toString("base64") });
  if (!protectedKeys[name]) throw new Error("The Office console registration key could not be protected.");
  const listener = createWindowsOfficeListener(key, handle);
  await new Promise<void>((ready, failed) => {
    listener.once("error", failed);
    listener.listen(pipePath(name, key), () => { listener.off("error", failed); ready(); });
  });
  const registration = join(directory, name + ".dpapi");
  const temporary = registration + ".tmp";
  try {
    writeFileSync(temporary, Buffer.from(protectedKeys[name], "base64"), { flag: "wx" });
    renameSync(temporary, registration);
  } catch (error) {
    listener.close();
    try { unlinkSync(temporary); } catch { /* No partial registration to remove. */ }
    throw error;
  }
  listener.once("close", () => {
    try { unlinkSync(registration); } catch { /* The registration was already removed. */ }
  });
  return listener;
}

export async function discoverWindowsOfficeConsoles(scope: string, signal?: AbortSignal): Promise<WindowsOfficeEndpoint[]> {
  const directory = registryDirectory();
  if (!lstatSync(directory).isDirectory()) throw new Error("The Office console registry must be a directory.");
  const pattern = new RegExp(`^(${scope}-[0-9a-f]{24})\\.dpapi$`);
  const registrations = readdirSync(directory).flatMap(file => {
    const name = pattern.exec(file)?.[1];
    if (!name) return [];
    const registration = join(directory, file);
    try {
      const stat = lstatSync(registration);
      if (!stat.isFile() || stat.size === 0 || stat.size > 1_024) return [];
      return [{ name, registration, stale: Date.now() - stat.mtimeMs > 60_000, blob: readFileSync(registration).toString("base64") }];
    } catch { return []; }
  });
  if (!registrations.length) return [];
  const keys = await protectKeys("Unprotect", Object.fromEntries(registrations.map(({ name, blob }) => [name, blob])), signal);
  return registrations.flatMap(({ name, registration, stale }) => {
    const key = Buffer.from(keys[name] ?? "", "base64");
    return key.length === keyBytes ? [{ type: "windows", path: pipePath(name, key), registration, stale, key }] : [];
  });
}
