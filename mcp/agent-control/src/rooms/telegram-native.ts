import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "tdl";

export type TelegramClient = Pick<Client, "on" | "invoke" | "close">;
export interface TelegramProject {
  apiId: number;
  apiHash: string;
}

export interface TelegramSessionStorage {
  readonly directory: string;
  encryptionKey(): Promise<string>;
  wasConnected(): Promise<boolean>;
  connected(): Promise<void>;
  disconnected(): Promise<void>;
}

let library: Promise<typeof import("tdl")> | undefined;

export async function createTelegramClient(project: TelegramProject, state: TelegramSessionStorage): Promise<TelegramClient> {
  const databaseEncryptionKey = await state.encryptionKey();
  library ??= Promise.all([import("tdl"), import("prebuilt-tdlib")]).then(([tdl, prebuilt]) => {
    tdl.configure({ tdjson: prebuilt.getTdjson(), verbosityLevel: 0, receiveTimeout: 1 });
    return tdl;
  }).catch(error => { library = undefined; throw error; });
  const tdl = await library;
  return tdl.createClient({ ...project, databaseEncryptionKey, databaseDirectory: state.directory,
    filesDirectory: state.directory, tdlibParameters: { device_model: "Agent Control", application_version: "1.0",
      use_message_database: false, use_chat_info_database: false, use_file_database: false, use_secret_chats: false } });
}

async function privateDirectory(path: string) {
  await mkdir(path, { mode: 0o700 }).catch(error => {
    if (error.code !== "EEXIST") throw error;
  });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw new Error("Unsafe Telegram storage.");
}

export class TelegramState implements TelegramSessionStorage {
  readonly directory: string;
  private readonly marker: string;

  constructor(private readonly root: string) {
    this.directory = join(root, "telegram");
    this.marker = join(this.directory, "connected");
  }

  async wasConnected() {
    try { return (await lstat(this.marker)).isFile(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  async connected() {
    await writeFile(this.marker, "", { mode: 0o600, flag: "wx" }).catch(error => {
      if (error.code !== "EEXIST") throw error;
    });
  }

  async disconnected() {
    await unlink(this.marker).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  async encryptionKey() {
    // The existing controller home can be user-configured. Check the private credential
    // boundary and its direct child before passing either directory to TDLib.
    await privateDirectory(this.root);
    await privateDirectory(this.directory);
    const path = join(this.directory, "encryption-key");
    await writeFile(path, randomBytes(32).toString("base64"), { mode: 0o600, flag: "wx" }).catch(error => {
      if (error.code !== "EEXIST") throw error;
    });
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || stat.size !== 44) throw new Error("Unsafe Telegram storage.");
      const key = await file.readFile("utf8");
      if (!/^[\w+/]{43}=$/.test(key)) throw new Error("Invalid Telegram storage key.");
      return key;
    } finally { await file.close(); }
  }
}
