import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import { cpus, freemem, homedir, totalmem } from "node:os";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";

export const SYSTEM_STATS_ROUTE = "/api/control/rooms/system";

export interface SystemCapacity {
  totalBytes: number;
  availableBytes: number;
}

export interface SystemSnapshot {
  cpuPercent: number | null;
  ram: SystemCapacity | null;
  disk: SystemCapacity | null;
}

const runFile = promisify(execFile);

function cpuTimes() {
  const cores = cpus();
  let total = 0;
  let idle = 0;
  for (const { times } of cores) {
    total += times.user + times.nice + times.sys + times.idle + times.irq;
    idle += times.idle;
  }
  return { cores: cores.length, total, idle };
}

async function cpuUsage(): Promise<number | null> {
  const before = cpuTimes();
  await setTimeout(250);
  const after = cpuTimes();
  const duration = after.total - before.total;
  const idle = after.idle - before.idle;
  if (!before.cores || before.cores !== after.cores || duration <= 0 || idle < 0 || idle > duration) return null;
  return Math.round((1 - idle / duration) * 100);
}

function capacity(totalBytes: number, availableBytes: number): SystemCapacity | null {
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0 || !Number.isSafeInteger(availableBytes) || availableBytes < 0) return null;
  return { totalBytes, availableBytes: Math.min(totalBytes, availableBytes) };
}

async function memory(): Promise<SystemCapacity | null> {
  const total = totalmem();
  if (process.platform !== "darwin") return capacity(total, freemem());

  // Free pages alone make a Mac with a populated file cache look out of RAM.
  const { stdout } = await runFile("/usr/bin/vm_stat", [], {
    timeout: 800, maxBuffer: 8 * 1024, env: { ...process.env, LC_ALL: "C" },
  });
  const pageSize = Number(/page size of (\d+) bytes/.exec(stdout)?.[1]);
  const pages = new Map(Array.from(stdout.matchAll(/^([^:\r\n]+):\s+(\d+)\./gm), ([, label, count]) => [label, Number(count)]));
  const anonymous = pages.get("Anonymous pages");
  const purgeable = pages.get("Pages purgeable");
  const wired = pages.get("Pages wired down");
  const compressed = pages.get("Pages occupied by compressor");
  if (!pageSize || anonymous === undefined || purgeable === undefined || wired === undefined || compressed === undefined) return null;
  const used = (Math.max(0, anonymous - purgeable) + wired + compressed) * pageSize;
  return capacity(total, Math.max(0, total - used));
}

async function diskSpace(): Promise<SystemCapacity | null> {
  const { bsize, blocks, bavail } = await statfs(homedir(), { bigint: true });
  return capacity(Number(blocks * bsize), Number(bavail * bsize));
}

export function createSystemSampler() {
  let pending: Promise<SystemSnapshot> | undefined;
  return () => (pending ??= Promise.all([
    cpuUsage().catch(() => null), memory().catch(() => null), diskSpace().catch(() => null),
  ]).then(([cpuPercent, ram, disk]) => ({ cpuPercent, ram, disk })).finally(() => { pending = undefined; }));
}
