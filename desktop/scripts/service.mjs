import { join } from "node:path";
import { startStaticWebServer } from "./mcp/agent-control/dist/cli/web.js";
import { startControlServer } from "./mcp/agent-control/dist/control-server.js";

// Rust owns this child and its stdin. Losing the parent must not orphan a console.
const [port, apiPort] = process.argv.slice(2).map(Number);
const host = "localhost";
let web, api, stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  process.stdin.pause();
  const fallback = setTimeout(() => process.exit(1), 8000);
  fallback.unref();
  await Promise.all([api?.close(), new Promise(done => {
    if (!web) return done();
    web.close(done);
    web.closeAllConnections();
  })]);
  process.exit(0);
}

try {
  web = await startStaticWebServer({ host, port, rootDir: join(import.meta.dirname, "web-runtime") });
  api = await startControlServer({ host, port: apiPort, uiOrigin: "http://localhost:" + port, desktop: true });
  if (process.env.AGENT_CONTROL_DESKTOP_TRACE) {
    web.once("request", () => console.error("Desktop received the first web request."));
    const observe = (request, response) => {
      if (request.url !== "/api/control/office-console/poll" || request.method !== "POST") return;
      api.server.off("request", observe);
      response.once("finish", () => console.error("Desktop console poll status", response.statusCode));
    };
    api.server.on("request", observe);
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.stdin.once("end", stop).resume();
  process.stdout.write("ready\n");
} catch (error) {
  if (process.env.AGENT_CONTROL_DESKTOP_TRACE) console.error("Service startup failed", error.code ?? error.name);
  process.stdout.write(error.code === "EADDRINUSE" ? "busy\n" : "failed\n");
  await stop();
}
