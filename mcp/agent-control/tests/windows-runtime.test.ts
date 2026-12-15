import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { expect, test, vi } from "vitest";
import { createCodexSocketProxy } from "../src/adapters/codex-socket.js";
import { findExecutable } from "../src/core/executables.js";
import { startStaticWebServer } from "../src/cli/web.js";

test("serves packaged assets from a path with spaces", async () => {
  const root = mkdtempSync(join(tmpdir(), "Agent Control assets "));
  writeFileSync(join(root, "index.html"), "Agent Control");
  writeFileSync(join(root, "usage summary.js"), "export {};");
  const server = await startStaticWebServer({ rootDir: root, host: "localhost", port: 0 });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing console port.");
    const url = `http://localhost:${address.port}`;
    const asset = await fetch(url + "/usage%20summary.js");
    expect(await asset.text()).toBe("export {};");
    expect((await fetch(url + "/%5C..%5Coutside.js")).status).toBe(404);
  } finally {
    server.close();
    server.closeAllConnections();
    await once(server, "close");
    rmSync(root, { force: true, recursive: true });
  }
});

test.runIf(process.platform === "win32")("resolves native executables in quoted PATH entries and never executes batch shims", () => {
  const root = mkdtempSync(join(tmpdir(), "Agent Control bin "));
  const executable = join(root, "codex.exe");
  copyFileSync(process.execPath, executable);
  writeFileSync(join(root, "codex.cmd"), "exit /b 127");
  vi.stubEnv("PATH", `"${root}"`);
  try {
    expect(findExecutable("codex")).toBe(executable);
    expect(findExecutable(executable)).toBe(executable);
    expect(findExecutable(join(root, "codex.cmd"))).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { force: true, recursive: true });
  }
});

test.skipIf(process.platform === "win32")("uses the Codex byte proxy for a WebSocket handshake and response", async () => {
  const root = mkdtempSync(join("/tmp", "ac proxy "));
  const socketPath = join(root, "control & test.sock");
  const executable = join(root, "codex test");
  const relay = join(root, "relay.cjs");
  writeFileSync(executable, '#!/bin/sh\nexec "$AC_TEST_NODE" "$AC_TEST_RELAY" "$@"\n', { mode: 0o700 });
  writeFileSync(relay, `
    const [appServer, proxy, flag, path] = process.argv.slice(2);
    if (appServer !== "app-server" || proxy !== "proxy" || flag !== "--sock") process.exit(1);
    const socket = require("node:net").connect(path);
    process.stdin.pipe(socket).pipe(process.stdout);
    socket.on("close", () => process.stdin.pause());
  `);
  vi.stubEnv("AC_TEST_NODE", process.execPath);
  vi.stubEnv("AC_TEST_RELAY", relay);
  const http = createServer();
  const server = new WebSocketServer({ server: http, perMessageDeflate: false });
  http.listen(socketPath);
  await once(http, "listening");
  server.on("connection", connection => {
    connection.on("message", data => connection.send("confirmed: " + data.toString()));
  });

  const client = new WebSocket("ws://localhost/", {
    createConnection: () => createCodexSocketProxy(executable, socketPath),
    perMessageDeflate: false
  });
  try {
    await once(client, "open");
    client.send("initialize");
    const [response] = await once(client, "message");
    expect(String(response)).toBe("confirmed: initialize");
  } finally {
    client.terminate();
    for (const connection of server.clients) connection.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await new Promise<void>(resolve => http.close(() => resolve()));
    vi.unstubAllEnvs();
    rmSync(root, { force: true, recursive: true });
  }
});
