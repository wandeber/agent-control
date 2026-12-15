import { describe, expect, it } from "vitest";
import type { UsageAttribution } from "../src/usage/attribution.js";
import { summarizeUsage } from "../src/usage/summary.js";
import type { UsageRecord } from "../src/usage/types.js";

const attribution: UsageAttribution = {
  companies: [{ id: "studio", name: "Studio" }],
  departments: [{ id: "art", companyId: "studio", name: "Art" }],
  bots: [{ id: "illustrator", companyId: "studio", departmentId: "art", name: "Illustrator" }],
  resolveThreadId: id => id === "control:illustrator" ? "codex:studio" : id,
  identify: (id, timestamp) => id === "codex:studio" && timestamp >= 15
    ? { companyId: "studio", departmentId: "art", botId: "illustrator", title: "Illustration" } : {},
};

const assigned: UsageRecord = {
  id: "generated-response", sessionId: "codex:studio", timestamp: 20, harness: "codex", provider: "openai",
  model: "gpt-6.2-sol", projectId: "art-project", input: 1_000_000, cacheRead: 200_000, cacheWrite: 100_000, output: 100_000, reasoning: 40_000,
  priceable: true,
};

describe("Office usage dashboard", () => {
  it("counts a response once, keeps both Codex clients and marks incomplete data", () => {
    const external: UsageRecord = {
      id: assigned.id, sessionId: "codex:external", timestamp: 18, harness: "codex-cli", input: 80, output: 20,
    };
    const result = summarizeUsage([assigned, assigned, external, { ...assigned, id: "old", timestamp: 4 }], attribution, {}, 5, 25);
    expect(result.threadCount).toBe(2);
    expect(result.models.map(row => row.harness)).toEqual(["codex", "codex-cli"]);
    expect(result.totals.tokens).toEqual({ input: 1_000_080, cacheRead: 200_000, cacheWrite: 100_000, output: 100_020, reasoning: 40_000 });
    expect(result.totals.partial).toEqual(["cacheRead", "cacheWrite", "reasoning"]);
    expect(result.totals.estimatedUsd).toBeCloseTo(2.67);
    expect(result.totals.partialEstimate).toBe(true);
    expect(result.models[1].estimatedUsd).toBe(null);
  });

  it("applies time-bounded company, department, bot and native thread ownership", () => {
    const records = [assigned, { ...assigned, id: "earlier", timestamp: 12, projectId: "other-project", input: 99 }];
    const owned = summarizeUsage(records, attribution, { departmentId: "art", companyId: "studio", botId: "illustrator", threadId: "control:illustrator" }, 5, 25);
    expect(owned.totals.tokens.input).toBe(1_000_000);
    expect(owned.threads[0]).toMatchObject({ title: "Illustration", companyId: "studio", botId: "illustrator" });
    expect(summarizeUsage(records, attribution, { companyId: "unassigned" }, 5, 25).totals.tokens.input).toBe(99);
    expect(summarizeUsage(records, attribution, { projectId: "art-project" }, 5, 25).totals.tokens.input).toBe(1_000_000);
    expect(summarizeUsage(records, attribution, { threadId: "absent" }, 5, 25).totals).toMatchObject({ tokens: {}, estimatedUsd: null });
  });
});
