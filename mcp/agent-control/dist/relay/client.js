import WebSocket from "ws";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { endpoint, RelayError } from "./types.js";
const dial = (url, headers) => new WebSocket(url, {
    headers, handshakeTimeout: 10000, maxPayload: 256 * 1024, perMessageDeflate: false, followRedirects: false
});
const event = z.object({
    type: z.literal("event"), id: z.string().uuid(), routeId: z.string().regex(/^[0-9a-f]{32}$/),
    lifecycle: z.boolean().optional(), body: z.unknown().optional(), bodyBase64: z.string().optional()
});
export class RelayClient {
    config;
    receive;
    request;
    connect;
    socket;
    retry;
    attempts = 0;
    stop = new AbortController();
    tests = new Set();
    check;
    state = "connecting";
    constructor(config, receive, request = fetch, connect = dial) {
        this.config = config;
        this.receive = receive;
        this.request = request;
        this.connect = connect;
    }
    get headers() { return { Authorization: "Bearer " + this.config.key }; }
    async call(path, method, body) {
        const response = await this.request(endpoint(this.config) + "/v1/" + path, {
            method, redirect: "error", signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(10000)]),
            headers: { ...this.headers, "Content-Type": "application/json" }, body: JSON.stringify(body)
        });
        if (!response.ok)
            throw new RelayError(response.status === 401 || response.status === 403 ?
                "This Worker did not accept the pairing key." : "Worker request failed (HTTP " + response.status + ").", 502);
        return response;
    }
    async verify() {
        const nonce = randomBytes(32).toString("hex");
        const origin = endpoint(this.config);
        const proof = await this.request(origin + "/v1/pair/" + nonce, {
            redirect: "error", signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(10000)])
        });
        const expected = createHmac("sha256", Buffer.from(this.config.key, "hex"))
            .update("pair:" + new URL(origin).hostname + ":" + nonce).digest();
        const signed = proof.ok && z.object({ proof: z.string().regex(/^[A-Za-z0-9+/]{43}=$/) }).safeParse(await proof.json().catch(() => undefined));
        if (!signed || !signed.success || !timingSafeEqual(Buffer.from(signed.data.proof), Buffer.from(expected.toString("base64"))))
            throw new RelayError("Could not verify this Worker. Check the URL and pairing secret.", 409);
        const response = await this.call("status", "GET");
        if ((await response.json()).protocol !== 1)
            throw new RelayError("This Worker is not compatible with this desktop version.", 409);
    }
    async route(id, hook) {
        if (!/^[a-f0-9]{32}$/.test(id))
            throw new RelayError("Invalid webhook identifier.");
        await this.call("routes/" + id, hook ? "PUT" : "DELETE", hook);
        return endpoint(this.config) + "/hooks/" + id;
    }
    start() {
        if (this.stop.signal.aborted || this.socket)
            return;
        const socket = this.socket = this.connect(endpoint(this.config).replace("https:", "wss:") + "/v1/events", this.headers);
        let responsive = true;
        const ready = setTimeout(() => socket.terminate(), 14000);
        const heartbeat = setInterval(() => {
            if (!responsive)
                return socket.terminate();
            responsive = false;
            if (socket.readyState === WebSocket.OPEN)
                socket.ping();
        }, 45000);
        heartbeat.unref();
        socket.on("pong", () => { responsive = true; });
        socket.on("error", () => socket.terminate());
        socket.on("message", data => {
            if (this.socket !== socket)
                return;
            let item;
            try {
                item = JSON.parse(data.toString());
            }
            catch {
                socket.terminate();
                return;
            }
            if (item?.type === "ready" && item.protocol === 1) {
                clearTimeout(ready);
                this.attempts = 0;
                this.state = "connected";
                this.check?.();
            }
            else if (item?.type === "test" && typeof item.id === "string" && this.check) {
                if (this.tests.size < 10)
                    this.tests.add(item.id);
                this.check();
            }
            else {
                const parsed = event.safeParse(item);
                if (!parsed.success)
                    return;
                void this.receive(parsed.data).then(() => {
                    if (this.socket === socket && socket.readyState === WebSocket.OPEN)
                        socket.send(JSON.stringify({ type: "ack", id: parsed.data.id }));
                }).catch(() => socket.terminate());
            }
        });
        socket.on("close", () => {
            clearTimeout(ready);
            clearInterval(heartbeat);
            if (this.socket !== socket)
                return;
            this.socket = undefined;
            this.state = "reconnecting";
            this.retry = setTimeout(() => this.start(), Math.min(60000, 1000 * 2 ** this.attempts++) + Math.random() * 500);
            this.retry.unref();
        });
    }
    // An HTTP success alone does not demonstrate delivery to this desktop.
    async test() {
        const wait = (ok) => new Promise((resolve, reject) => {
            const finish = (error) => {
                clearTimeout(timer);
                this.stop.signal.removeEventListener("abort", cancel);
                this.check = undefined;
                if (error)
                    reject(error);
                else
                    resolve();
            };
            const cancel = () => finish(new RelayError("No matching WebSocket notification received. Retry once the Worker is online.", 504));
            const timer = setTimeout(cancel, 12000);
            this.stop.signal.addEventListener("abort", cancel, { once: true });
            this.check = () => { if (ok())
                finish(); };
            if (this.stop.signal.aborted)
                cancel();
            else
                this.check();
        });
        await wait(() => this.state === "connected");
        this.tests.clear();
        // The test can arrive on the socket before its HTTP receipt.
        this.check = () => { };
        try {
            const receipt = z.object({ id: z.string().uuid() }).parse(await (await this.call("test", "POST")).json());
            await wait(() => this.tests.has(receipt.id));
        }
        finally {
            this.check = undefined;
            this.tests.clear();
        }
    }
    close() {
        this.stop.abort();
        clearTimeout(this.retry);
        const socket = this.socket;
        this.socket = undefined;
        socket?.terminate();
    }
}
