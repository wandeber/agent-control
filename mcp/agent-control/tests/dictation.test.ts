import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DictationEngine, validateExternalDictationEndpoint } from "../src/activity/dictation.js";

const ffmpeg = spawnSync("ffmpeg", ["-hide_banner", "-h", "protocol=fd"], { encoding: "utf8" });
const hasSeekableDecoder = ffmpeg.stdout?.includes("fd AVOptions");
const transcriptionPath = "/v1/audio/transcriptions";
const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
});

async function listen(handler: RequestListener): Promise<string> {
  const server = createServer(handler).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  return `http://localhost:${(server.address() as AddressInfo).port}${transcriptionPath}`;
}

function silence(seconds: number): Buffer {
  const samples = 16_000 * seconds;
  const bytes = samples * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.write("WAVEfmt ", 8);
  header.write("data", 36);
  header.writeUInt32LE(bytes + 36, 4);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.writeUInt32LE(bytes, 40);
  return Buffer.concat([header, Buffer.alloc(bytes)]);
}

it("only accepts loopback HTTP transcription URLs without credentials", () => {
  expect(validateExternalDictationEndpoint("http://[::1]:8000/v1/audio/transcriptions").hostname).toBe("[::1]");
  for (const endpoint of [
    `http://localhost.example.com${transcriptionPath}`,
    `http://user:password@localhost${transcriptionPath}`,
    `http://localhost${transcriptionPath}?key=secret`,
    "http://127.0.0.1:8000/v1/other",
  ]) {
    expect(() => validateExternalDictationEndpoint(endpoint)).toThrow(/loopback/);
  }
});

describe.skipIf(!hasSeekableDecoder)("external dictation", () => {
  it("posts the configured model and WAV file as multipart and returns the transcript", async () => {
    let posted: Promise<FormData> | undefined;
    const endpoint = await listen(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      posted = new Response(Buffer.concat(chunks), {
        headers: { "Content-Type": request.headers["content-type"] ?? "" },
      }).formData();
      response.end(JSON.stringify({ text: "  Hola, mundo.  " }));
    });

    const result = await new DictationEngine().transcribe(silence(1), "audio/wav", {
      mode: "external", endpoint, model: "shared-model",
    });
    const data = await posted;
    const file = data?.get("file") as File;
    expect(result).toBe("Hola, mundo.");
    expect(data?.get("model")).toBe("shared-model");
    expect(file.type).toBe("audio/wav");
    expect(Buffer.from(await file.arrayBuffer())).toEqual(silence(1));
  });

  it("decodes a recording whose media metadata follows the audio data", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agent-control-dictation-test-"));
    try {
      const file = join(directory, "recording.mov");
      const wav = silence(6);
      const muxer = spawnSync("ffmpeg", ["-f", "wav", "-i", "pipe:0", "-c:a", "pcm_s16le", file], { input: wav });
      expect(muxer.status, muxer.stderr?.toString()).toBe(0);
      const incoming = await readFile(file);
      expect(incoming.indexOf("moov")).toBeGreaterThan(incoming.indexOf("mdat"));
      const endpoint = await listen(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        response.end(JSON.stringify({ text: body.includes(wav) ? "decoded" : "invalid" }));
      });

      await expect(new DictationEngine().transcribe(incoming, "audio/mp4", {
        mode: "external", endpoint, model: "shared-model",
      })).resolves.toBe("decoded");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects decoded recordings longer than five minutes before uploading them", async () => {
    let requests = 0;
    const endpoint = await listen((_request, response) => {
      ++requests;
      response.end(JSON.stringify({ text: "" }));
    });
    await expect(new DictationEngine().transcribe(silence(301), "audio/wav", {
      mode: "external", endpoint, model: "shared-model",
    })).rejects.toThrow("five minutes");
    expect(requests).toBe(0);
  });

  it("does not resend audio to a redirect target", async () => {
    const paths: string[] = [];
    const endpoint = await listen((request, response) => {
      paths.push(request.url ?? "");
      request.resume();
      if (request.url === transcriptionPath) response.writeHead(307, { Location: "/redirected" });
      response.end(JSON.stringify({ text: "" }));
    });
    await expect(new DictationEngine().transcribe(silence(1), "audio/wav", {
      mode: "external", endpoint, model: "shared-model",
    })).rejects.toThrow("rejected the recording");
    expect(paths).toEqual([transcriptionPath]);
  });

  it("cancels a transcription while the external service is processing it", async () => {
    const controller = new AbortController();
    const endpoint = await listen((request) => {
      request.resume();
      request.once("end", () => controller.abort());
    });
    const transcription = new DictationEngine().transcribe(silence(1), "audio/wav", {
      mode: "external", endpoint, model: "shared-model",
    }, controller.signal);
    await expect(transcription).rejects.toMatchObject({ name: "AbortError" });
  });
});
