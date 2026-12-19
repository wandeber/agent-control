import { createHash } from "node:crypto";
import { ControllerError } from "../core/errors.js";
import { requireCodexExecutable } from "../core/executables.js";
import { cliEnvironment, selectCodexAccount } from "../usage/codex-cli-profiles.js";
import { readCodexAccount } from "../usage/quotas.js";
import { CodexAppServerClient } from "./codex-thread-adapter.js";

export interface CodexAccountBinding { id: string; home: string; owner: string }

export function codexOwnerKey(workspace: unknown, user: unknown) {
  if (typeof workspace !== "string" || !workspace || typeof user !== "string" || !user) return;
  return createHash("sha256").update(JSON.stringify([workspace, user])).digest("hex");
}

export function boundAccount(data?: Record<string, unknown> | null): CodexAccountBinding | undefined {
  return data?.codex_account as CodexAccountBinding | undefined;
}

const accountError = () => new ControllerError("Codex could not verify the selected workspace and user. Check the original account sign-in.", "backend_unavailable");

/** Read identity through Codex. The credential store and raw identifiers stay outside Agent Control. */
export async function withCodexAccount<T>(id: string, action: (client: CodexAppServerClient, binding: CodexAccountBinding,
  snapshot: Awaited<ReturnType<typeof readCodexAccount>>) => Promise<T>, expected?: Partial<CodexAccountBinding>) {
  const { home } = await selectCodexAccount(id);
  if (expected?.home && expected.home !== home) throw accountError();
  const client = new CodexAppServerClient("stdio://", undefined, {
    executable: requireCodexExecutable(), args: ["app-server", "--listen", "stdio://"],
    env: { ...cliEnvironment(home), AGENT_CONTROL_TOKEN: undefined, AGENT_CONTROL_ADMIN_KEY: undefined }
  }, ":memory:");
  const timer = setTimeout(() => client.close(true), 10_000);
  try {
    await client.initialize();
    const snapshot = await readCodexAccount(client);
    const owner = codexOwnerKey(snapshot.workspace, snapshot.user);
    if (!snapshot.owner || !owner || (expected?.owner && expected.owner !== owner)) throw accountError();
    return await action(client, { id, home, owner }, snapshot);
  } catch {
    throw accountError();
  } finally {
    clearTimeout(timer);
    await client.closeAndWait().catch(() => client.close(true));
  }
}

export function verifyCodexAccount(id: string, expected?: Partial<CodexAccountBinding>) {
  return withCodexAccount(id, async (_client, account) => account, expected);
}
