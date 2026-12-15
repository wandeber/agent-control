import { afterEach, expect, it, vi } from "vitest";
import { desktopConversationHash, openDesktopConversation, readDesktopConversation } from "./desktop-console";

afterEach(() => vi.unstubAllGlobals());

it("opens only the selected chat on the same origin and service port", () => {
  const open = vi.fn();
  const location = new URL("http://localhost:3766/?apiPort=3767&run_id=other#/office");
  vi.stubGlobal("window", { __AGENT_CONTROL_DESKTOP__: "main", location, open });
  const conversation = { companyId: "company", projectId: "R&D + Docs", conversationKey: "control:agent-42" };

  openDesktopConversation(conversation);

  expect(open).toHaveBeenCalledOnce();
  const [address, target] = open.mock.lastCall!;
  const url = new URL(address);
  expect(target).toBe("_blank");
  expect(url.origin).toBe(location.origin);
  expect(url.search).toBe("?apiPort=3767");
  expect(url.hash).toMatch(/^#\/conversations\?/);
  expect(readDesktopConversation(url.hash)).toEqual(conversation);
});

it("retains a channel and an empty project identifier across a reload", () => {
  const target = { companyId: "company-42", projectId: "", channel: { from: "research", to: "*" } };

  expect(readDesktopConversation(desktopConversationHash(target))).toEqual(target);
});
