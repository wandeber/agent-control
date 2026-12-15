import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildTranscript, type TranscriptMessage } from "@/lib/chat-transcript";
import type { PermissionRequest } from "@/lib/types";
import { Transcript } from "./chat-transcript";

function command(id: string, command: string, status = "completed"): TranscriptMessage {
  return { id, role: "tool", metadata: { threadId: "thread", turnId: "turn",
    tool_activity: { call_id: id, name: "exec_command", status, command } } };
}

describe("shared chat transcript", () => {
  it("keeps assistant updates in chronological order between collapsed tool batches", () => {
    const html = renderToStaticMarkup(<Transcript blocks={buildTranscript([
      command("1", "first command"),
      command("2", "second command"),
      { role: "assistant", text: '{ "tool": "This is an assistant update." }', metadata: { messageId: "reply" } },
      command("3", "third command"),
      command("4", "fourth command", "running"),
      { role: "assistant", text: "The result is **ready**.", metadata: { messageId: "reply" } }
    ])} />);

    const batches = [...html.matchAll(/2 tool calls/g)].map(match => match.index);
    expect(batches).toHaveLength(2);
    expect(html.indexOf("This is an assistant update.")).toBeGreaterThan(batches[0]);
    expect(html.indexOf("This is an assistant update.")).toBeLessThan(batches[1]);
    expect(html.indexOf("<strong>ready</strong>")).toBeGreaterThan(batches[1]);
    expect(html).toContain("1 running");
    expect(html).not.toContain("first command");
    expect(html).not.toContain("second command");
    expect(html).not.toContain("fourth command");
  });

  it("shows approvals outside the tool disclosure and includes commands awaiting a result", () => {
    const request: PermissionRequest = { request_id: "request", agent_id: "agent", thread_id: "thread", turn_id: "turn",
      item_id: "1", kind: "command", title: "Command permission", reason: null, scope: { command: "inspect file" },
      scope_complete: true, choices: ["approve", "reject"], state: "pending", decision: null, created_at: "2026-12-14" };
    const html = renderToStaticMarkup(<Transcript permissions={[request]} blocks={buildTranscript([
      command("1", "inspect file", "running"),
      command("2", "read package")
    ])} />);

    expect(html).toContain("2 tool calls");
    expect(html.indexOf('data-permission-id="request"')).toBeGreaterThan(html.indexOf("</details>"));
    expect(html).toContain(">Approve</button>");
  });

  it("keeps long prompts readable without loading remote Markdown images", () => {
    const prompt = "Review the Runtime Contract. ".repeat(70);
    const html = renderToStaticMarkup(<Transcript blocks={buildTranscript([
      { role: "user", text: `${prompt}\n\n![Schema](https://example.test/diagram.png)` },
    ])} />);

    expect(html).toContain(prompt.trim());
    expect(html).not.toContain("<details");
    expect(html).not.toContain("<img");
    expect(html).toContain('href="https://example.test/diagram.png"');
  });

  it("distinguishes a direct note from the result and keeps delegation data optional in Office", () => {
    const assignment = [
      "Check the palette.", "", "Office assignment 39c7c34b-031c-41d9-affb-0f38e182e72b", "",
      "Company and project: Studio", 'Roster: [{"member":2,"name":"Pixel"}]', "",
      "Office channels", '"Art" 1 "Nora" (lead), 2 "Pixel"'
    ].join("\n");
    const html = renderToStaticMarkup(<Transcript blocks={buildTranscript([
      { role: "user", text: assignment },
      { role: "assistant", text: '@dm[Art/1] Add blue.\n**Contrast is good.**\n@delegate [{"member":2,"stage":1,"brief":"Draw"}]' },
      { role: "user", text: "How do I mention a team?" },
      { role: "assistant", text: "@team Example" }
    ])} />);
    const visible = html.replace(/<details[^>]*>(.*?)<\/summary>.*?<\/details>/gs, "$1");
    expect(visible).toContain("Direct · Nora · Art");
    expect(visible).toContain("Add blue.");
    expect(visible).toContain("<strong>Contrast is good.</strong>");
    expect(visible).toContain("Delegation request · Pixel");
    expect(visible).not.toContain("@delegate");
    expect(visible).toContain("@team Example");
  });
});
