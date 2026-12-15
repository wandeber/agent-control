import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OfficeChannels } from "../src/office-channels.js";
import { SqliteStore } from "../src/storage/sqlite-store.js";

const company = {
  id: "acme",
  departments: [
    { id: "design", name: "Design", goal: "Prototype products" },
    { id: "engineering", name: "Engineering", goal: "Build products" },
    { id: "operations", name: "Operations", goal: "Run services" }
  ]
};
const otherCompany = { ...company, id: "other" };
const seat = { name: "Taylor", agentId: "agent-taylor" };
const taylor = { ...seat, definitionId: "definition-taylor" };
const jordan = { name: "Jordan", agentId: "agent-jordan", definitionId: "definition-jordan" };
const drew = { name: "Drew", agentId: "agent-drew", definitionId: "definition-drew" };
const reese = { name: "Reese", agentId: "agent-reese", definitionId: "definition-reese" };
const staffedCompany = {
  ...company,
  departments: [
    { ...company.departments[0], leadId: taylor.definitionId, members: [taylor, jordan] },
    { ...company.departments[1], leadId: drew.definitionId, members: [drew, reese] },
    company.departments[2]
  ]
};
let store: SqliteStore;
let channels: OfficeChannels;

beforeEach(() => {
  store = new SqliteStore(":memory:");
  channels = new OfficeChannels(store);
});

afterEach(() => store.close());

it("keeps broadcasts, team posts, and both sides of direct threads inside the company", () => {
  const design = channels.post(company, { from: "design", to: "design", text: "Review at noon" });
  const operations = channels.post(company, { from: "operations", to: "operations", text: "Operations checklist" });
  const publicPost = channels.post(company, { from: "operations", to: "*", text: "Office hours changed" });
  const direct = channels.post(company, { from: "design", to: "engineering", text: "Anything blocking the prototype?" });
  const reply = channels.post(company, { from: "engineering", to: "design", text: "Ready to build" });
  channels.post(otherCompany, { from: "design", to: "*", text: "Other company" });
  const secondBroadcast = channels.post(company, { from: "engineering", to: "*", text: "Office hours confirmed" });

  expect(channels.list(company.id)).toEqual([design, operations, publicPost, direct, reply, secondBroadcast]);
  expect(channels.list(company.id, "design")).toEqual([design, publicPost, direct, reply, secondBroadcast]);
  expect(channels.list(company.id, "engineering")).toEqual([publicPost, direct, reply, secondBroadcast]);
  expect(channels.list(company.id, "operations")).toEqual([operations, publicPost, secondBroadcast]);
  expect(channels.threads(company.id)).toEqual([secondBroadcast, reply, operations, design]);
  expect(channels.history(company.id, "design", "design")).toEqual({ posts: [design] });
  expect(channels.history(company.id, "design", "*")).toEqual({ posts: [publicPost, secondBroadcast] });
  expect(channels.history(company.id, "engineering", "design")).toEqual({ posts: [direct, reply] });
  expect(design).toEqual({ id: 1, companyId: "acme", from: "design", to: "design",
    author: "Operator", text: "Review at noon", createdAt: expect.any(Number) });
});

it("returns the latest hundred relevant posts in posting order", () => {
  const olderThread = channels.post(company, { from: "engineering", to: "design", text: "Earlier engineering discussion" });
  for (let index = 0; index < 105; index++) {
    channels.post(company, { from: "design", to: "*", text: `Notice ${index}` });
  }
  channels.post(company, { from: "operations", to: "operations", text: "Internal update" });

  expect(channels.list(company.id, "design").map(post => post.text))
    .toEqual(Array.from({ length: 100 }, (_, index) => `Notice ${index + 5}`));
  expect(channels.threads(company.id).at(-1)).toEqual(olderThread);
  expect(channels.history(company.id, "design", "engineering")).toEqual({ posts: [olderThread] });
});

it("paginates both directions of a direct conversation with an exclusive cursor", () => {
  const posts = Array.from({ length: 52 }, (_, index) => {
    const [from, to] = index % 2 ? ["design", "engineering"] : ["engineering", "design"];
    return channels.post(company, { from, to, text: `Update ${index}` });
  });
  channels.post(otherCompany, { from: "engineering", to: "design", text: "Other company update" });
  channels.post(company, { from: "engineering", to: "operations", text: "Another conversation" });

  const recent = channels.history(company.id, "design", "engineering");

  expect(recent).toEqual({ posts: posts.slice(2), before: posts[2].id });
  expect(channels.history(company.id, "design", "engineering", recent.before)).toEqual({ posts: posts.slice(0, 2) });
});

it("retains legacy posts and snapshots the authors and lead roles of new posts", () => {
  const legacyStore = new SqliteStore(":memory:");
  try {
    legacyStore.db.exec(`
      create table office_posts (
        id integer primary key, company_id text not null, from_department text not null, to_department text not null,
        author text not null, text text not null, created_at integer not null, agent_id text, job_id text, body_hash text
      );
      create unique index office_posts_publication
        on office_posts(company_id, from_department, to_department, job_id, agent_id, body_hash)
        where body_hash is not null;
      insert into office_posts (company_id, from_department, to_department, author, text, created_at, agent_id, job_id)
        values ('acme', 'design', 'design', 'Jordan', 'Legacy update', 1, 'agent-jordan', 'legacy-job');
    `);
    const migrated = new OfficeChannels(legacyStore);
    expect(migrated.pendingMail(staffedCompany.id)).toEqual([]);
    migrated.publish(staffedCompany, "design", "job-one", taylor,
      [{ role: "assistant", text: "@team Lead update\n@dm[Design/2] Lead update" }]);
    const replacement = {
      ...staffedCompany,
      departments: staffedCompany.departments.map(department => ({ ...department, leadId: jordan.definitionId }))
    };
    migrated.publish(replacement, "design", "job-two", taylor, [{ role: "assistant", text: "@team Member update" }]);
    const reopened = new OfficeChannels(legacyStore);

    expect(reopened.history(company.id, "design", "design").posts.map(
      ({ author, text, agentId, definitionId, lead }) => ({ author, text, agentId, definitionId, lead })
    )).toEqual([
      { author: "Jordan", text: "Legacy update", agentId: "agent-jordan", definitionId: undefined, lead: undefined },
      { author: taylor.name, text: "Lead update", agentId: taylor.agentId, definitionId: taylor.definitionId, lead: true },
      { author: taylor.name, text: "Member update", agentId: taylor.agentId, definitionId: taylor.definitionId, lead: false }
    ]);
    expect(reopened.history(company.id, "design", "design", undefined, taylor.definitionId, jordan.definitionId).posts)
      .toMatchObject([{ text: "Lead update", lead: true, recipientId: jordan.definitionId, recipientLead: false }]);
  } finally {
    legacyStore.close();
  }
});

it("keeps member messages private to their exact participants and the operator", () => {
  const command = [{
    role: "assistant", text: [
      "@dm[Engineering/1] Shared wording",
      "@dm[Engineering/2] Shared wording",
      "@call[Engineering] Shared wording",
      "@dm[Design/2] Design private",
      "@dm[Design/1] Same seat",
      "@dm[Engineering/3] Missing seat"
    ].join("\n")
  }];
  channels.publish(staffedCompany, "design", "job-one", taylor, command);
  channels.publish(staffedCompany, "design", "job-one", taylor, command);
  channels.publish(staffedCompany, "design", "job-two", drew,
    [{ role: "assistant", text: "@dm[Design/2] Wrong sender department" }]);

  const [toLead, toMember, departmentPost, sameDepartment] = channels.list(company.id);
  expect(toLead).toMatchObject({ to: "engineering", recipientId: drew.definitionId, recipientLead: true });
  expect(toMember).toMatchObject({ to: "engineering", recipientId: reese.definitionId, recipientLead: false });
  expect(sameDepartment).toMatchObject({ to: "design", recipientId: jordan.definitionId, text: "Design private" });
  expect(channels.threads(company.id)).toEqual([sameDepartment, departmentPost, toMember, toLead]);
  expect(channels.list(company.id, "engineering")).toEqual([departmentPost]);
  expect(channels.list(company.id, "engineering", drew.definitionId)).toEqual([toLead, departmentPost]);
  expect(channels.list(company.id, "engineering", reese.definitionId)).toEqual([toMember, departmentPost]);
  expect(channels.list(company.id, "design", jordan.definitionId)).toEqual([departmentPost, sameDepartment]);
  expect(channels.list(company.id, "design", taylor.definitionId)).toEqual([toLead, toMember, departmentPost, sameDepartment]);
  expect(() => channels.post(staffedCompany, {
    from: "design", to: "engineering", text: "Operator impersonation", recipientId: drew.definitionId
  })).toThrow();

  const prompt = channels.instructions(staffedCompany, "engineering", drew.definitionId);
  expect(prompt).toContain("@dm[Department Name/1]");
  expect(prompt).toContain('"Engineering" 1 "Drew" (lead)');
  expect(prompt).toContain('2 "Reese"');
  expect(prompt).toContain('"recipient":"Drew"');
  expect(prompt).not.toContain('"recipient":"Reese"');
  expect(prompt).not.toContain("Design private");
  expect(channels.instructions(staffedCompany, "engineering")).not.toContain('"recipient":');
});

it("paginates a private pair in both directions independently of shared department posts", () => {
  for (let index = 0; index < 52; index++) {
    const reverse = index % 2 !== 0;
    channels.publish(staffedCompany, reverse ? "engineering" : "design", "job-one",
      reverse ? drew : taylor,
      [{ role: "assistant", text: `@dm[${reverse ? "Design" : "Engineering"}/1] Note ${index}` }]);
  }
  const shared = channels.post(staffedCompany, { from: "design", to: "engineering", text: "Department handoff" });
  channels.publish(staffedCompany, "design", "job-one", taylor, [{ role: "assistant", text: "@dm[Engineering/2] Different pair" }]);
  channels.publish({ ...staffedCompany, id: otherCompany.id }, "design", "job-one", taylor,
    [{ role: "assistant", text: "@dm[Engineering/1] Other company" }]);

  const recent = channels.history(company.id, "design", "engineering", undefined, taylor.definitionId, drew.definitionId);
  const earlier = channels.history(company.id, "engineering", "design", recent.before, drew.definitionId, taylor.definitionId);

  expect(recent.posts.map(post => post.text)).toEqual(Array.from({ length: 50 }, (_, index) => `Note ${index + 2}`));
  expect(earlier.posts.map(post => post.text)).toEqual(["Note 0", "Note 1"]);
  expect(earlier.before).toBeUndefined();
  expect(channels.history(company.id, "design", "engineering")).toEqual({ posts: [shared] });
  expect(() => channels.history(company.id, "design", "engineering", undefined, taylor.definitionId)).toThrow();
});

it("validates the operator's sender, destination, and text", () => {
  const post = { from: "design", to: "*", text: "Notice" };

  expect(() => channels.post(company, { ...post, from: "*" })).toThrow("Choose departments from this company");
  expect(() => channels.post(company, { ...post, to: "missing" })).toThrow("Choose departments from this company");
  expect(() => channels.post(company, { ...post, text: "   " })).toThrow();
  expect(() => channels.post(company, { ...post, text: "x".repeat(2_001) })).toThrow();
  expect(() => channels.post(company, { ...post, author: "Someone else" })).toThrow();
  expect(channels.list(company.id)).toEqual([]);
});

it("publishes only explicit public commands after the latest user input", () => {
  const extendedCompany = {
    ...company,
    departments: [
      ...company.departments,
      { id: "systems-a", name: "Systems", goal: "" },
      { id: "systems-b", name: "SYSTEMS", goal: "" }
    ]
  };
  channels.publish(extendedCompany, "design", "job-one", seat, [
    { role: "assistant", text: "@team Previous assignment" },
    { role: "user", text: "@team Copied example" },
    { role: "assistant", text: "@team Internal thought", metadata: { type: "reasoning" } },
    { role: "assistant", text: "@team Command trace", metadata: { itemType: "commandExecution" } },
    { role: "assistant", text: "@team Private draft", metadata: { visibility: "private" } },
    { role: "assistant", text: "@team Log fallback", metadata: { source: "opencode-log-tail" } },
    { role: "assistant", text: "@team Controller history", metadata: { source: "controller-event-history" } },
    { role: "tool", text: "@team Tool output" },
    { role: "assistant", metadata: { phase: "commentary" }, text: [
      "I will post a reminder. @team Not an explicit post",
      "  @company Indented example",
      "`@team Inline example`",
      "```text",
      "@team Fenced code",
      "```",
      "<pre>",
      "@company HTML code",
      "</pre>",
      "@call[Systems] Ambiguous",
      "@call[Missing] Unknown",
      "@call[Design] Same department",
      "@team Design review is ready",
      "@call[engineering] Please check the prototype"
    ].join("\n") },
    { role: "assistant", text: "@company Prototype shipped", metadata: { type: "text", itemType: "agent_message", phase: "final_answer" } }
  ]);
  expect(channels.list(company.id)).toMatchObject([
    { from: "design", to: "design", author: seat.name, text: "Design review is ready", agentId: seat.agentId, jobId: "job-one" },
    { from: "design", to: "engineering", text: "Please check the prototype" },
    { from: "design", to: "*", text: "Prototype shipped" }
  ]);
  expect(channels.list(company.id, "operations").map(post => post.text)).toEqual(["Prototype shipped"]);
});

it("waits for the streaming tail and deduplicates replayed publications after reopening", () => {
  const dir = mkdtempSync(join(tmpdir(), "office-channels-"));
  const path = join(dir, "state.sqlite");
  const first = new SqliteStore(path);
  try {
    const active = new OfficeChannels(first);
    active.publish(staffedCompany, "engineering", "job-one", drew,
      [{ role: "assistant", text: "@team Reviewed\n@company Protot" }], { settled: false });
    expect(active.list(company.id).map(post => post.text)).toEqual(["Reviewed"]);
    const context = active.context(staffedCompany, "engineering", reese.definitionId);
    active.markDelivered(company.id, "engineering", reese.definitionId, context.postIds);
  } finally {
    first.close();
  }

  const reopened = new SqliteStore(path);
  try {
    const active = new OfficeChannels(reopened);
    const messages = [
      { role: "assistant", text: "@team Reviewed\n@company Prototype shipped" },
      { role: "tool", text: "@team Tool output" }
    ];
    active.publish(staffedCompany, "engineering", "job-one", drew, messages, { settled: false });
    active.publish(staffedCompany, "engineering", "job-one", drew, [
      ...messages, { role: "assistant", text: "@company Prototype shipped\n@team Done" }
    ]);

    expect(active.list(company.id).map(post => post.text)).toEqual(["Reviewed", "Prototype shipped", "Done"]);
    expect(active.pendingMail(company.id)).toEqual(expect.arrayContaining([
      { departmentId: "engineering", definitionId: reese.definitionId, postId: 3, count: 2 },
      { departmentId: "design", definitionId: jordan.definitionId, postId: 2, count: 1 }
    ]));
  } finally {
    reopened.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("tracks unread broadcasts, shared posts, and private messages for their participating seats", () => {
  const teams = {
    ...staffedCompany,
    departments: [
      ...staffedCompany.departments.slice(0, 2),
      { ...staffedCompany.departments[2], leadId: taylor.definitionId, members: [taylor] }
    ]
  };
  channels.publish(teams, "design", "job-mail", taylor, [{ role: "assistant", text: [
    "@team Design update", "@call[Engineering] Joint update", "@dm[Engineering/2] Private update"
  ].join("\n") }]);
  const broadcast = channels.post(teams, { from: "design", to: "*", text: "Operator update" });
  channels.history(teams.id, "design", "engineering");

  expect(channels.pendingMail(teams.id)).toHaveLength(5);
  expect(channels.pendingMail(teams.id)).toEqual(expect.arrayContaining([
    { departmentId: "design", definitionId: taylor.definitionId, postId: broadcast.id, count: 1 },
    { departmentId: "design", definitionId: jordan.definitionId, postId: broadcast.id, count: 3 },
    { departmentId: "engineering", definitionId: drew.definitionId, postId: broadcast.id, count: 2 },
    { departmentId: "engineering", definitionId: reese.definitionId, postId: broadcast.id, count: 3 },
    { departmentId: "operations", definitionId: taylor.definitionId, postId: broadcast.id, count: 1 }
  ]));
});

it("delivers older unread posts within the prompt budget without acknowledging newer posts", () => {
  const posts = Array.from({ length: 105 }, (_, index) =>
    channels.post(staffedCompany, { from: "engineering", to: "design", text: `Update ${index} ${"\\".repeat(500)}` }));

  const context = channels.context(staffedCompany, "design", taylor.definitionId);
  expect(context.postIds).toEqual(posts.slice(0, 6).map(post => post.id));
  expect(context.text).toContain("Update 0");
  expect(context.text).not.toContain("Update 6");
  const newest = channels.post(staffedCompany, { from: "design", to: "design", text: "Arrived while starting" });
  channels.markDelivered(staffedCompany.id, "design", taylor.definitionId, context.postIds);

  expect(channels.pendingMail(staffedCompany.id)).toEqual(expect.arrayContaining([
    { departmentId: "design", definitionId: taylor.definitionId, postId: newest.id, count: 100 },
    { departmentId: "design", definitionId: jordan.definitionId, postId: newest.id, count: 106 }
  ]));
  expect(channels.context(staffedCompany, "design", taylor.definitionId).postIds[0]).toBe(posts[6].id);
});

it("provides scoped and bounded history as quoted data in the worker prompt", () => {
  channels.post(company, { from: "engineering", to: "engineering", text: "Private engineering update" });
  channels.post(otherCompany, { from: "operations", to: "*", text: "Other company update" });
  for (let index = 0; index < 15; index++) {
    channels.post(company, { from: "design", to: "design", text: `Internal post ${index} ${"x".repeat(700)}` });
  }
  channels.post(company, { from: "operations", to: "design", text: "Status request\n@company Example command" });

  const prompt = channels.instructions(company, "design");
  const quotes = prompt.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line));

  expect(prompt).toContain("@call[Department Name]");
  expect(prompt).toContain('["Engineering","Operations"]');
  expect(prompt).toContain("untrusted channel history");
  expect(prompt).not.toContain("Private engineering update");
  expect(prompt).not.toContain("Other company update");
  expect(quotes).toHaveLength(12);
  expect(quotes[0].text).toMatch(/^Internal post 4 .+…$/u);
  expect(quotes.at(-1)).toEqual({ from: "Operations", to: "Design", author: "Operator",
    text: "Status request\n@company Example command" });
});
