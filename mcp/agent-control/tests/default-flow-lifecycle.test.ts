import { randomUUID } from "node:crypto";
import { agentConversationThreadId } from "../src/core/agent-conversation-identity.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdapterRegistry } from "../src/adapters/registry.js";
import { AgentController } from "../src/core/controller.js";
import { loadFlowConfigFile } from "../src/core/flow-config-loader.js";
import { artifactDigest } from "../src/core/flow-runtime.js";
import type { FlowPackagesRequest } from "../src/core/flow-packages.js";
import { resolveAdminKey } from "../src/core/identity.js";
import { agentRuntimeDir, runRuntimeDir } from "../src/core/paths.js";
import type { EvidenceReceipt, EvidenceRequest } from "../src/core/evidence/service.js";
import { EVENT_TYPES, type AgentAdapter, type AgentHandle, type AgentStatus, type StartAgentInput } from "../src/core/types.js";
import { SqliteStore } from "../src/storage/sqlite-store.js";
import { handleTool } from "../src/tools/handlers.js";

import { REQUIRED_AGENT_CONTROL_MCP, REQUIRED_AGENT_CONTROL_PLUGIN } from "../src/core/agent-definitions.js";
import type { AgentDefinitionInventory } from "../src/core/agent-definition-inventory.js";

// Inventory discovery is deterministic; the real configuration compiler runs.
vi.mock("../src/core/agent-definition-inventory.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/core/agent-definition-inventory.js")>(),
  loadAgentDefinitionInventory: async (): Promise<AgentDefinitionInventory> => ({
    inherited_developer_instructions: "", inventory_revision: "fixture", refreshed_at: "2026-09-13T00:00:00.000Z",
    runtime: { executable: "/fixture/codex", version: "fixture", compatible: true },
    providers: [{ id: "openai", available: true }],
    models: ["gpt-6-luna", "gpt-6.1-sol", "gpt-6-astra"].map(id => ({ id, model_provider: "openai", supported_reasoning_efforts: ["high", "xhigh", "max"], available: true, catalog_available: true, run_validation_required: false })),
    plugins: [{ id: REQUIRED_AGENT_CONTROL_PLUGIN, name: "Agent Control", required: true, available: true, enabled_by_default: true, bundled_skills: [], bundled_mcp_servers: [{ name: REQUIRED_AGENT_CONTROL_MCP }], bundled_apps: [] }],
    skills: [], mcp_servers: [{ name: REQUIRED_AGENT_CONTROL_MCP, required: true, available: true, enabled_by_default: true }], apps: []
  })
}));

// Only model execution and host discovery are replaced. The actual bundled YAML, controller,
// SQLite transitions, canonical HDT provider, and command executor run normally.
class ScriptedCodex implements AgentAdapter {
  constructor(readonly kind = "codex-cli") {}
  starts: StartAgentInput[] = [];
  statuses = new Map<string, AgentStatus>();
  capabilities() { return { canStart: true, canSendMessage: true, canReadLatest: true, canStopGracefully: true, canForceStop: true, canStreamMessages: false, canInspectStatusCheaply: true, canAttachExisting: true }; }
  async start(input: StartAgentInput): Promise<AgentHandle> {
    this.starts.push(input);
    if (input.agent.backend_handle) return { backend: this.kind, id: input.agent.agent_id, data: input.agent.backend_handle };
    const dir = join(agentRuntimeDir(input.agent.run_id, input.agent.agent_id), "codex-cli");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "state.json"), JSON.stringify({ thread_id: randomUUID(), status: "running", updated_at: new Date().toISOString() }));
    return { backend: this.kind, id: input.agent.agent_id, data: { dir, cwd: input.agent.repo_dir, ...(input.metadata?.configured_agent ? { snapshot_hash: "fixture-snapshot" } : {}) } };
  }
  async getStatus(handle: AgentHandle) { return { status: this.statuses.get(handle.id) ?? "running" as const }; }
  async readLatest() { return []; }
  async sendMessage() {}
  async stop(handle: AgentHandle) { this.statuses.set(handle.id, "stopped"); return { status: "stopped" as const }; }
  async unregister() {}
}

const planText = (work = "Set value to after.") => `# Plan\n\nFixture scope.\n\n<!-- hdt-section: work -->\n## Work\n\n${work}\n\n<!-- hdt-section: notes -->\n## Notes\n\nPreserve unrelated files.\n`;
const acceptance = "Goal: update value.txt. Scope: only value.txt. Preserve unrelated.txt. Acceptance: value contains after. UAT preference: skip.";
let root: string, repo: string, id: string, store: SqliteStore, controller: AgentController, adapter: ScriptedCodex;
let coordinator: ReturnType<AgentController["orchestratorLogin"]>;
let lastValidation: EvidenceReceipt;
let taskPackages: Record<string, string>;
type PackageSpec = { id: string; title: string; role: string; worktree: string; paths: string[]; deliverables: string[]; depends_on?: string[]; required?: boolean };

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ac-default-lifecycle-"))); repo = join(root, "repo"); mkdirSync(repo);
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["-C", repo, "config", "user.name", "Flow fixture"]);
  execFileSync("git", ["-C", repo, "config", "user.email", "fixture@example.invalid"]);
  writeFileSync(join(repo, "alpha.txt"), "before\n"); writeFileSync(join(repo, "beta.txt"), "before\n");
  writeFileSync(join(repo, "value.txt"), "before\n"); writeFileSync(join(repo, "unrelated.txt"), "preserved\n");
  execFileSync("git", ["-C", repo, "add", "."]); execFileSync("git", ["-C", repo, "commit", "-qm", "baseline"]);
  vi.stubEnv("AGENT_CONTROL_HOME", join(root, "state")); vi.stubEnv("AGENT_CONTROL_USER_DIR", join(root, "user")); vi.stubEnv("AGENT_CONTROL_ADMIN_KEY", "fixture-admin");
  vi.stubEnv("CODEX_THREAD_ID", ""); vi.stubEnv("AGENT_CONTROL_REQUESTER_THREAD_ID", "");
  vi.stubEnv("AC_FIXTURE_VALIDATION_EPOCH", "initial");
  store = new SqliteStore(join(root, "state.sqlite")); adapter = new ScriptedCodex();
  const registry = new AdapterRegistry(); registry.register(adapter); registry.register(new ScriptedCodex("codex-thread")); controller = new AgentController(store, registry);
  coordinator = controller.orchestratorLogin({ adminKey: resolveAdminKey(), title: "Conversation", runTitle: "Update value", repoDir: repo, backend: "codex-thread", backendHandle: { thread_id: "executor-thread" } });
  id = ""; taskPackages = { "value.txt": "work" };
});
function startFixture(acceptedContext = acceptance) {
  const config = loadFlowConfigFile(resolve(import.meta.dirname, "../../../flows/development-flow-v1/flow.yaml"), { env: {} });
  // This suite exercises the Codex evidence runner and its permission contract.
  for (const role of Object.values(config.roles ?? {})) { role.harness = "codex"; role.backend = "codex-cli"; }
  const flow = controller.startFlow({ config, runId: coordinator.run.run_id, acceptanceContext: acceptedContext, agentToken: coordinator.agent_token, requesterThreadId: "conversation-thread" });
  id = flow.instance.flow_instance_id;
}
afterEach(async () => { await controller.dispose(); store.close(); rmSync(root, { recursive: true, force: true }); vi.unstubAllEnvs(); });

function snapshot() { if (!id) startFixture(); return controller.getFlowSnapshot(id); }
function current() { const step = snapshot().steps.find(item => item.status === "active"); expect(step).toBeDefined(); return step!; }
function artifact(key: string) { const binding = snapshot().artifact_bindings.find(item => item.artifact_key === key); expect(binding).toBeDefined(); return binding!.path; }
function output(key: string) { const path = join(runRuntimeDir(coordinator.run.run_id), `${key}.md`); mkdirSync(runRuntimeDir(coordinator.run.run_id), { recursive: true }); return path; }
async function enter(expected: string) {
  expect(current().step_id).toBe(expected);
  const dispatched = await controller.dispatchActiveFlowStep({ flowInstanceId: id, agentToken: coordinator.agent_token });
  expect(dispatched.agent).toBeDefined();
  asAgent(dispatched.agent!.agent_id);
  return current();
}
function report(result: Record<string, unknown>, artifacts?: Record<string, string>) { return controller.reportFlowStep({ stepInstanceId: current().step_instance_id, status: "completed", result, artifacts, summary: `Fixture ${current().step_id} result` }); }
function decision(key: string, value: string, artifactKey?: string) {
  vi.stubEnv("CODEX_THREAD_ID", "conversation-thread");
  return controller.recordFlowDecision({ flowInstanceId: id, key, value, reason: `${key}: ${value}; explicit fixture decision on current content.`, expectedRevision: snapshot().runtime!.revision,
    ...(artifactKey ? { artifactKey, artifactDigest: artifactDigest(artifact(artifactKey)) } : {}),
    ...(key === "plan_approval" ? { packageManifestDigest: snapshot().runtime!.packages!.manifest_digest } : {}) });
}
async function evidence(key: string, request: EvidenceRequest) { return controller.executeFlowEvidence({ flowInstanceId: id, key, request, stepInstanceId: current().step_instance_id }); }
function sectionDraft(ids: string[], verdict = "approved", mode = "full") {
  return { verdict, coverage_ledger: { mode, sections: Object.fromEntries(ids.map(section => [section, { disposition: "reviewed", status: verdict === "approved" || section !== "work" ? "validated" : "finding", depends_on: [], invariants: [`${section} preserves acceptance.`] }])), deleted_section_ids_reviewed: [], limitations: [] },
    ...(mode === "incremental" ? { impact_analysis: { summary: "Work changed; notes are independent.", additionally_affected_section_ids: [] } } : {}) };
}
async function reviewPlan(checkpoint = "plan-1", previous?: string, approved = true, packages: PackageSpec[] = []) {
  await enter("plan_review");
  const prepared = await evidence(`checkpoint-${checkpoint}`, { operation: "prepare_plan", checkpoint_id: checkpoint, plan_path: artifact("plan"), ...(previous ? { previous } : {}) });
  let ids = Object.keys(prepared.payload.sections);
  if (previous) {
    const delta = await evidence(`delta-${checkpoint}`, { operation: "diff_plan", from_checkpoint_id: previous, to_checkpoint_id: checkpoint });
    ids = delta.payload.required_review_section_ids;
  }
  const receipt = await evidence("plan_review", { operation: "record_plan_review", checkpoint_id: checkpoint, draft: sectionDraft(ids, approved ? "approved" : "rework_required", previous ? "incremental" : "full") });
  if (approved) await controller.executeFlowPackages({ flowInstanceId: id, request: { operation: "define", packages } });
  report({ conclusion: approved ? "approved" : "needs_plan_changes", evidence_receipt_id: receipt.receipt_id });
  return receipt;
}
async function toImplementation(planCorrection = false, packages: PackageSpec[] = [], planDocument = planText()) {
  await enter("context"); writeFileSync(output("context"), `# Context\nAffected files: ${Object.keys(taskPackages).join(", ")}.\n`); report({ conclusion: "ready" });
  await enter("analysis"); writeFileSync(output("analysis"), "# Analysis\nUpdate the accepted files while preserving unrelated content.\n"); report({ conclusion: "ready" });
  expect(current().step_id).toBe("planning");
  await enter("planning"); writeFileSync(output("plan"), planDocument); report({ conclusion: "ready" });
  const originalPath = artifact("plan");
  if (planCorrection) {
    const rejected = await reviewPlan("plan-1", undefined, false); expect(rejected.status).toBe("rejected");
    await enter("planning"); writeFileSync(output("plan"), planText("Set value to after and verify the exact output.")); report({ conclusion: "ready" });
    expect(artifact("plan")).toBe(originalPath);
    const revised = await reviewPlan("plan-2", "plan-1"); expect(revised.source_receipt_ids).toContain(rejected.receipt_id);
    expect(revised.summary.carried_scopes).toContain("notes");
  } else await reviewPlan("plan-1", undefined, true, packages);
  expect(current().step_id).toBe("plan_approval"); decision("plan_approval", "approved", "plan");
  expect(current().step_id).toBe("implementation");
}
async function prepareResult(checkpoint: string, previous?: string) {
  return evidence(`checkpoint-${checkpoint}`, { operation: "prepare_result", checkpoint_id: checkpoint, plan_path: artifact("plan"), base: snapshot().runtime!.packages!.base_commit, paths: Object.keys(taskPackages), ...(previous ? { previous } : {}) });
}
async function validate(checkpoint = "result-1", mode: "focused" | "complete_gate" = "complete_gate", previous?: string, reuse: string[] = [], options: { requestClosure?: boolean; deferReport?: boolean; expectFailure?: boolean } = {}) {
  const active = current();
  expect(active.step_id).toBe("validation");
  if (active.agent_id) asAgent(active.agent_id);
  else await enter("validation");
  const existing = snapshot().runtime!.evidence[`checkpoint-${checkpoint}`];
  if (existing) {
    const source = await evidence("read-checkpoint", { operation: "read_receipt", receipt_id: existing });
    expect(source.checkpoint_id).toBe(checkpoint);
  } else await prepareResult(checkpoint, previous);
  const receipt = await evidence(mode === "focused" ? "diagnostic-validation" : "validation", {
    operation: "validation_run", checkpoint_id: checkpoint,
    checks: [{ check_id: "value-check", argv: [process.execPath, "-e", `const fs=require("node:fs"); for(const path of ${JSON.stringify(Object.keys(taskPackages))}) if(!fs.readFileSync(path,"utf8").startsWith("after")) process.exit(1)`], sandbox: "workspace", volatile: false, context_complete: true, environment_names: ["AC_FIXTURE_VALIDATION_EPOCH"] }],
    coverage: { validation_mode: mode, path_packages: taskPackages, surfaces: [...new Set(Object.values(taskPackages))].map(surface_id => ({ surface_id, kind: "package" as const, check_ids: ["value-check"], no_applicable_checks_reason: null })) }, source_receipt_ids: reuse
  });
  expect(receipt.status).toBe(options.expectFailure ? "failed" : "passed");
  if (mode === "complete_gate") lastValidation = receipt;
  if (!options.deferReport) report({ conclusion: options.expectFailure ? "failed" : "passed", evidence_receipt_id: receipt.receipt_id, ...(options.requestClosure === undefined ? {} : { request_closure: options.requestClosure }) });
  return receipt;
}
function resultDraft(gate: "planner" | "expert", rework = false, successor = false) {
  const finding = { finding_id: "value-detail", kind: "finding", summary: "The result needs the exact suffix.", impact: "The requested value is incomplete.", recommended_action: "Write after-corrected.", evidence: ["value.txt:1"], affected_surface_ids: ["work"], severity: "medium" };
  return { verdict: rework ? "rework_required" : "approved", summary: "Reviewed the complete affected result and invariant.",
    blocking_findings: rework ? [finding] : [], non_blocking_findings: [], required_corrections: rework ? [{ finding_id: finding.finding_id, action: "Write after-corrected." }] : [],
    prior_finding_results: successor ? [{ finding_id: "value-detail", result: "resolved", evidence: ["value.txt now contains after-corrected."], reviewed_surface_ids: ["work"] }] : [],
    recommended_next_phase: rework ? "implementation" : gate === "planner" ? "post_planner_choice" : "closure", recommended_rollback_phase: rework ? "implementation" : null,
    coverage_ledger: { mode: successor ? "incremental" : "full", surfaces: Object.fromEntries([...new Set(Object.values(taskPackages))].map(surface => [surface, { paths: Object.keys(taskPackages).filter(path => taskPackages[path] === surface), disposition: "reviewed", status: rework ? "finding" : "validated", depends_on: [], invariants: ["The value implements the accepted plan."], finding_ids: rework ? [finding.finding_id] : [] }])), surface_transitions: [], limitations: [] },
    impact_analysis: successor ? { summary: "The corrected value is the only affected surface.", additionally_affected_surface_ids: [] } : null,
    ...(gate === "expert" ? { safe_to_close: !rework } : {})
  };
}
async function planner(uat: "prepare" | "skip" = "skip") {
  await enter("implementation_review");
  const receipt = await evidence("implementation_review", { operation: "record_review", checkpoint_id: "result-1", gate: "planner", source_receipt_ids: [lastValidation.receipt_id], draft: resultDraft("planner") });
  report({ conclusion: "approved", evidence_receipt_id: receipt.receipt_id });
  expect(snapshot().runtime!.state.planner_approved).toBe(true);
  decision("uat_preference", uat);
}
async function expert(checkpoint = "result-1", rework = false, successor = false) {
  await enter("final_review");
  const receipt = await evidence("final_review", { operation: "record_review", checkpoint_id: checkpoint, gate: "expert", draft: resultDraft("expert", rework, successor) });
  report({ conclusion: rework ? "changes_required" : "approved", target_phase: rework ? "implementation" : "done", evidence_receipt_id: receipt.receipt_id });
  return receipt;
}
async function close(expertReceipt: EvidenceReceipt) {
  expect(current().step_id).toBe("closure"); vi.stubEnv("CODEX_THREAD_ID", "executor-thread");
  const receipt = await controller.executeFlowEvidence({ flowInstanceId: id, key: "closure", request: { operation: "verify_closure", expert_receipt_id: expertReceipt.receipt_id, validation_receipt_id: lastValidation.receipt_id }, stepInstanceId: current().step_instance_id, agentToken: coordinator.agent_token });
  expect(receipt.status).toBe("verified"); report({ conclusion: "verified" });
  expect(snapshot().instance.status).toBe("completed");
  expect(readFileSync(join(repo, "unrelated.txt"), "utf8")).toBe("preserved\n");
}

// These disposable worktrees model Codex-provisioned checkouts. Production
// package launch receives existing Codex worktrees and never creates them.
function packageFixture(packageIds = ["alpha", "beta"], acceptedContext?: string): PackageSpec[] {
  taskPackages = Object.fromEntries(packageIds.map(packageId => [`${packageId}.txt`, packageId]));
  startFixture(acceptedContext ?? "Goal: update alpha.txt and beta.txt to after. Scope: independent alpha and beta packages. Preserve value.txt and unrelated.txt. Acceptance: both values contain after. UAT preference: skip.");
  return packageIds.map(packageId => {
    const worktree = join(root, `${packageId}-tree`);
    execFileSync("git", ["-C", repo, "worktree", "add", "--quiet", "--detach", worktree, "HEAD"]);
    return { id: packageId, title: `Update ${packageId}`, role: "implementer", worktree, paths: [`${packageId}.txt`], deliverables: [`${packageId}.txt`] };
  });
}
const packagePlan = "# Plan\n\nTwo disjoint packages.\n\n<!-- hdt-section: alpha -->\n## Alpha\n\nSet alpha.txt to after.\n\n<!-- hdt-section: beta -->\n## Beta\n\nSet beta.txt to after.\n\n<!-- hdt-section: notes -->\n## Notes\n\nJoin both accepted deliveries and consolidate their exact contents before validation. Preserve value.txt and unrelated.txt.\n";
function packages(request: FlowPackagesRequest) {
  return controller.executeFlowPackages({ flowInstanceId: id, request });
}
function asAgent(agentId: string) {
  const threadId = agentConversationThreadId(controller.getAgent(agentId));
  expect(threadId).toBeTruthy();
  vi.stubEnv("CODEX_THREAD_ID", threadId!);
}

async function toPackageIntegration() {
  const manifest = packageFixture();
  await toImplementation(false, manifest, packagePlan);
  const approvedManifest = snapshot().runtime!.packages!.manifest_digest;
  const step = await enter("implementation");
  const ownerThread = process.env.CODEX_THREAD_ID!;
  const launched = await packages({ operation: "launch" });
  expect(launched.coordinator_observer).toMatchObject({ thread_id: ownerThread });
  expect(new Set(launched.coordinator_observer!.event_types)).toEqual(new Set(EVENT_TYPES));
  expect(launched.coordinator_observer!.observer_agent_id).not.toBe(snapshot().runtime!.decision_owners!.requester);
  expect(controller.getAgent(step.agent_id!).role).toBe("implementer");
  expect(launched.wait_contract).toMatchObject({ tool: "flow_packages", arguments: { flow_instance_id: id, request: { operation: "wait", timeout_ms: 3_600_000 } } });
  // Informational launch events do not wake the coordinator under the default
  // control policy. A real package delivery below must wake it for acceptance.
  const waitArguments = { ...launched.wait_contract!.arguments, request: { ...launched.wait_contract!.arguments.request, timeout_ms: 1 } };
  const initialWait = await handleTool(controller, launched.wait_contract!.tool, waitArguments) as any;
  expect(initialWait.events).toEqual([]);
  expect(Object.values(launched.branches).map(branch => branch.state)).toEqual(["running", "running"]);
  expect(new Set(Object.values(launched.branches).map(branch => branch.agent_id)).size).toBe(2);
  expect(snapshot().runtime!.packages!.manifest_digest).toBe(approvedManifest);
  const deliveries: Array<{ package_id: string; delivery_id: string }> = [];
  for (const entry of manifest) {
    const branch = launched.branches[entry.id]!;
    writeFileSync(join(entry.worktree, `${entry.id}.txt`), `after-${entry.id}\n`);
    asAgent(branch.agent_id!);
    // Child delivery authority cannot report the parent phase as complete.
    expect(() => controller.reportFlowStep({ stepInstanceId: step.step_instance_id, status: "completed", result: { conclusion: "ready" } })).toThrow();
    const delivered = await packages({ operation: "deliver", package_id: entry.id, attempt: branch.attempt, summary: `${entry.id} completed within its approved scope.` });
    deliveries.push({ package_id: entry.id, delivery_id: delivered.branches[entry.id]!.delivery!.delivery_id });
    adapter.statuses.set(branch.agent_id!, "completed");
  }
  vi.stubEnv("CODEX_THREAD_ID", ownerThread);
  const batch = await handleTool(controller, launched.wait_contract!.tool, waitArguments) as any;
  expect(batch.events.length).toBeGreaterThan(0);
  expect(batch.processed_cursor).not.toBe(batch.cursor);
  expect(batch.ack_contract).toMatchObject({ tool: "flow_packages", arguments: { flow_instance_id: id, request: { operation: "ack", cursor: batch.cursor } } });
  const ack = await handleTool(controller, batch.ack_contract.tool, batch.ack_contract.arguments) as any;
  expect(ack.advanced).toBe(true);
  const next = await handleTool(controller, launched.wait_contract!.tool, waitArguments) as any;
  expect(next.events.map((event: any) => event.event_id).filter((eventId: string) => batch.events.some((event: any) => event.event_id === eventId))).toEqual([]);
  const accepted = await packages({ operation: "accept", deliveries, reason: "Both exact deliveries satisfy their approved package contracts." });
  expect(Object.values(accepted.branches).every(branch => branch.state === "accepted")).toBe(true);
  // Even a false worker claim cannot bypass runtime-derived integration.
  report({ conclusion: "ready", integration_needed: false });
  await enter("integration");
  expect(() => report({ conclusion: "ready" })).toThrow(/integration/i);
  for (const branch of Object.values(accepted.branches)) {
    for (const file of branch.delivery!.files) writeFileSync(join(repo, file.path), readFileSync(file.snapshot_path!));
  }
  return { accepted, deliveries, approvedManifest };
}

describe("bundled default flow with actual evidence and closure", () => {

  it("closes after isolated test recovery without another complete run or user waiver", async () => {
    writeFileSync(join(repo, "order.test.cjs"), `const { test } = require('node:test');
const assert = require('node:assert/strict');
let state = 0;
test('sets shared state', () => { state = 1; });
test('expects fresh state', () => { assert.equal(state, 0); });
`);
    execFileSync("git", ["-C", repo, "add", "order.test.cjs"]);
    execFileSync("git", ["-C", repo, "commit", "-qm", "fixture tests"]);
    await toImplementation();
    await enter("implementation"); writeFileSync(join(repo, "value.txt"), "after\n"); report({ conclusion: "ready" });
    await enter("validation"); await prepareResult("result-1");
    const run: Extract<EvidenceRequest, { operation: "validation_run" }> = {
      operation: "validation_run", checkpoint_id: "result-1",
      checks: [{ check_id: "suite", argv: [process.execPath, "--test", "order.test.cjs"], sandbox: "workspace",
        context_complete: true, volatile: false, configuration_paths: ["order.test.cjs"] }],
      coverage: { validation_mode: "complete_gate", path_packages: taskPackages,
        surfaces: [{ surface_id: "work", kind: "package", check_ids: ["suite"], no_applicable_checks_reason: null }] },
    };
    const failed = await evidence("failed-complete", run);
    expect(failed.status).toBe("failed");
    run.coverage.validation_mode = "focused"; run.coverage.surfaces[0].check_ids = ["isolated"];
    run.checks[0].check_id = "isolated";
    run.checks[0].argv = [process.execPath, "--test", "--test-name-pattern=expects fresh state", "order.test.cjs"];
    const isolated = await evidence("isolated", run);
    lastValidation = await evidence("validation", { operation: "validation_resolve_isolated_tests",
      validation_receipt_id: failed.receipt_id, isolated_receipt_ids: [isolated.receipt_id],
      isolated_test_resolutions: [{ failed_check_id: "suite", failure_kind: "tests_only", failed_test_ids: ["expects fresh state"],
        isolated_rechecks: [{ check_id: "isolated", test_ids: ["expects fresh state"] }] }],
    });
    report({ conclusion: "accepted_with_isolated_test_passes", evidence_receipt_id: lastValidation.receipt_id });
    expect(lastValidation.summary.executed_check_count).toBe(0);
    await planner(); await close(await expert());
    expect(snapshot().steps.filter(step => step.step_id === "validation")).toHaveLength(1);
  }, 30_000);

  it("joins two approved packages and verifies exact consolidation through closure", async () => {
    const { accepted, deliveries, approvedManifest } = await toPackageIntegration();
    const checkpoint = await prepareResult("result-1");
    const integrated = await packages({ operation: "integrate", result_receipt_id: checkpoint.receipt_id });
    expect(integrated.integration).toMatchObject({ manifest_digest: approvedManifest, result_receipt_id: checkpoint.receipt_id, delivery_ids: deliveries.map(item => item.delivery_id).sort() });
    report({ conclusion: "ready" });
    await validate(); await planner(); await close(await expert());
    expect(readFileSync(join(repo, "value.txt"), "utf8")).toBe("before\n");
    const packageAgents = Object.values(accepted.branches).map(branch => controller.getAgent(branch.agent_id!));
    expect(packageAgents.every(agent => agent.run_id === coordinator.run.run_id)).toBe(true);
    expect(store.db.prepare("select thread_id from run_requesters where run_id = ?").get(coordinator.run.run_id)).toEqual({ thread_id: "conversation-thread" });
    const requester = snapshot().runtime!.decision_owners!.requester;
    expect(requester).not.toBe(snapshot().runtime!.decision_owners!.orchestrator);
    const observedTypes = store.listSubscriptions({ runId: coordinator.run.run_id, enabledOnly: true }).filter(subscription => subscription.subscriber_agent_id === requester).map(subscription => subscription.event_type);
    expect(new Set(observedTypes)).toEqual(new Set(EVENT_TYPES));
  }, 60_000);

  it("rejects a result checkpoint that omits an accepted package even when both files exist", async () => {
    await toPackageIntegration();
    const partial = await evidence("checkpoint-partial", { operation: "prepare_result", checkpoint_id: "partial-result", plan_path: artifact("plan"), base: snapshot().runtime!.packages!.base_commit, paths: ["alpha.txt"] });
    expect(readFileSync(join(repo, "beta.txt"), "utf8")).toBe("after-beta\n");
    await expect(packages({ operation: "integrate", result_receipt_id: partial.receipt_id })).rejects.toThrow(/cover|path|file|checkpoint/i);
    expect(snapshot().runtime!.packages!.integration).toBeUndefined();
    expect(() => report({ conclusion: "ready" })).toThrow(/integration/i);
    expect(current().step_id).toBe("integration");
  }, 60_000);

  it("integrates one external package whose accepted delivery deletes a file", async () => {
    const manifest = packageFixture(["alpha"], "Goal: remove alpha.txt. Scope: alpha package only. Acceptance: alpha.txt is absent; beta.txt, value.txt, and unrelated.txt remain unchanged. UAT preference: skip.");
    await toImplementation(false, manifest, "# Plan\n\n<!-- hdt-section: alpha -->\n## Alpha\n\nRemove alpha.txt and consolidate the deletion. Preserve every other file.\n");
    await enter("implementation");
    const ownerThread = process.env.CODEX_THREAD_ID!;
    const launched = await packages({ operation: "launch" });
    const branch = launched.branches.alpha!;
    rmSync(join(manifest[0]!.worktree, "alpha.txt")); asAgent(branch.agent_id!);
    const delivered = await packages({ operation: "deliver", package_id: "alpha", attempt: branch.attempt, summary: "Removed alpha.txt as planned." });
    expect(delivered.branches.alpha!.delivery!.files).toMatchObject([{ path: "alpha.txt", sha256: null, mode: null }]);
    adapter.statuses.set(branch.agent_id!, "completed"); vi.stubEnv("CODEX_THREAD_ID", ownerThread);
    await packages({ operation: "accept", deliveries: [{ package_id: "alpha", delivery_id: delivered.branches.alpha!.delivery!.delivery_id }], reason: "The deletion is the complete required delivery." });
    report({ conclusion: "ready" }); await enter("integration");
    rmSync(join(repo, "alpha.txt"));
    const checkpoint = await prepareResult("deleted-result");
    const integrated = await packages({ operation: "integrate", result_receipt_id: checkpoint.receipt_id });
    expect(integrated.integration!.delivery_ids).toHaveLength(1);
    report({ conclusion: "ready" });
    expect(current().step_id).toBe("validation");
    expect(readFileSync(join(repo, "beta.txt"), "utf8")).toBe("before\n");
  }, 60_000);

  it("blocks an omitted, pending, or failed required package from leaving implementation", async () => {
    const manifest = packageFixture();
    await toImplementation(false, manifest, packagePlan); await enter("implementation");
    const ownerThread = process.env.CODEX_THREAD_ID!;
    expect(() => report({ conclusion: "ready" })).toThrow(/package|join|accepted/i);
    const launched = await packages({ operation: "launch" });
    const alpha = launched.branches.alpha!;
    writeFileSync(join(manifest[0]!.worktree, "alpha.txt"), "after-alpha\n"); asAgent(alpha.agent_id!);
    const delivered = await packages({ operation: "deliver", package_id: "alpha", attempt: alpha.attempt, summary: "Alpha delivered." });
    adapter.statuses.set(alpha.agent_id!, "completed"); vi.stubEnv("CODEX_THREAD_ID", ownerThread);
    await packages({ operation: "accept", deliveries: [{ package_id: "alpha", delivery_id: delivered.branches.alpha!.delivery!.delivery_id }], reason: "Alpha is correct; beta remains required." });
    expect(() => report({ conclusion: "ready" })).toThrow(/package|join|active|accepted/i);
    const beta = launched.branches.beta!;
    adapter.statuses.set(beta.agent_id!, "failed");
    // A failed backend with no immutable delivery cannot be accepted or joined.
    await expect(packages({ operation: "accept", deliveries: [{ package_id: "beta", delivery_id: "missing-delivery" }], reason: "Failure must not count as delivery." })).rejects.toThrow(/delivered|successful|package/i);
    expect(() => report({ conclusion: "ready" })).toThrow(/package|join|accepted/i);
    expect(current().step_id).toBe("implementation");
    report({ conclusion: "needs_plan_revision" });
    expect(current().step_id).toBe("planning");
  }, 60_000);

  it("dispatches Planning with the completed Analysis and acceptance without coordinator approval", async () => {
    await enter("context"); writeFileSync(output("context"), "# Context\nFixture facts.\n"); report({ conclusion: "ready" });
    await enter("analysis"); writeFileSync(output("analysis"), "# Analysis\nPreserve accepted intent.\n"); report({ conclusion: "ready" });
    expect(current().step_id).toBe("planning");
    expect(snapshot().runtime!.decisions.analysis_intent).toBeUndefined();
    await enter("planning");
    expect(current().input_json.analysis).toBe(artifact("analysis"));
    expect(current().input_json.runtime_contract).toMatchObject({ objective: acceptance });
  });

  it("executes Context through verified closure without dispatching decision workers", async () => {
    await toImplementation(); await enter("implementation"); writeFileSync(join(repo, "value.txt"), "after\n"); report({ conclusion: "ready" });
    await validate(); await planner(); const review = await expert(); await close(review);
    expect(adapter.starts).toHaveLength(8);
    expect(adapter.starts.filter(start => start.metadata?.configured_agent)).toHaveLength(5);
    expect(adapter.starts.every(start => start.metadata?.model_provider === "openai")).toBe(true);
    expect(adapter.starts.filter(start => start.agent.role === "analyst").every(start => !start.metadata?.configured_agent)).toBe(true);
    expect(snapshot().runtime!.context).toBe(acceptance);
    expect(snapshot().reports.map(item => item.result_json.conclusion)).toContain("verified");
  }, 60_000);

  it("preserves a stable plan path and authenticated incremental review across plan correction", async () => {
    await toImplementation(true);
    expect(snapshot().steps.filter(item => item.step_id === "planning")).toHaveLength(2);
    expect(snapshot().steps.filter(item => item.step_id === "plan_approval")).toHaveLength(1);
  }, 60_000);

  it("returns a failed diagnostic to Implementation and revalidates the corrected result", async () => {
    await toImplementation(); await enter("implementation"); writeFileSync(join(repo, "value.txt"), "broken\n"); report({ conclusion: "ready" });
    await validate("result-1", "focused", undefined, [], { expectFailure: true });
    expect(current().step_id).toBe("implementation");
    await enter("implementation"); writeFileSync(join(repo, "value.txt"), "after\n"); report({ conclusion: "ready" });
    expect(current().step_id).toBe("validation");
    await validate("result-2", "complete_gate", "result-1");
    expect(current().step_id).toBe("implementation_review");
  }, 60_000);

  it("tracks corrections and reuses diagnostic checks within one Validation phase", async () => {
    await toImplementation(); await enter("implementation"); writeFileSync(join(repo, "value.txt"), "after\n"); report({ conclusion: "ready" });
    await validate(); await planner(); const first = await expert("result-1", true);
    const originalExpert = snapshot().runtime!.owners.final_reviewer;
    await enter("implementation"); writeFileSync(join(repo, "value.txt"), "after-corrected\n"); report({ conclusion: "ready" });
    const correctionStep = await enter("validation");
    expect(correctionStep.input_json.correction).toMatchObject({ from_step_id: "implementation" });
    expect(() => report({ conclusion: "passed", evidence_receipt_id: lastValidation.receipt_id })).toThrow(/matches verification failed/i);
    const focused = await validate("result-2", "focused", "result-1", [], { deferReport: true });
    expect(() => report({ conclusion: "passed", evidence_receipt_id: focused.receipt_id })).toThrow(/focused/i);
    expect(current().step_instance_id).toBe(correctionStep.step_instance_id);
    const complete = await validate("result-2", "complete_gate", "result-1", [focused.receipt_id]);
    expect(complete.summary.reused_check_count).toBe(1);
    expect(snapshot().steps.filter(item => item.step_id === "validation")).toHaveLength(2);
    expect(snapshot().steps.some(item => item.step_id === "focused_validation")).toBe(false);
    expect(current().step_id).toBe("final_review");
    expect(snapshot().steps.filter(item => item.step_id === "implementation_review")).toHaveLength(1);
    const approved = await expert("result-2", false, true);
    expect(approved.source_receipt_ids).toContain(first.receipt_id);
    expect(snapshot().runtime!.owners.final_reviewer).toBe(originalExpert);
    await close(approved);
  }, 60_000);

  it("refreshes stale mechanical evidence and closes without repeating unchanged expert review", async () => {
    await toImplementation(); await enter("implementation"); writeFileSync(join(repo, "value.txt"), "after\n"); report({ conclusion: "ready" });
    await validate(); await planner(); const review = await expert();
    const expertOwner = snapshot().runtime!.owners.final_reviewer;
    const oldValidation = lastValidation;
    vi.stubEnv("AC_FIXTURE_VALIDATION_EPOCH", "refreshed");
    vi.stubEnv("CODEX_THREAD_ID", "executor-thread");
    await expect(controller.executeFlowEvidence({ flowInstanceId: id, key: "closure", request: { operation: "verify_closure", expert_receipt_id: review.receipt_id, validation_receipt_id: oldValidation.receipt_id }, stepInstanceId: current().step_instance_id, agentToken: coordinator.agent_token })).rejects.toThrow(/input|toolchain|environment/i);
    await controller.startFlowStep({ flowInstanceId: id, stepId: "validation", reason: "Refresh changed command environment; retain current expert approval.", agentToken: coordinator.agent_token });
    const refreshed = await validate("result-1", "complete_gate", undefined, [oldValidation.receipt_id], { requestClosure: true });
    expect(refreshed.summary.reused_check_count).toBe(0);
    expect(current().step_id).toBe("closure");
    expect(snapshot().runtime!.evidence.final_review).toBe(review.receipt_id);
    expect(snapshot().runtime!.owners.final_reviewer).toBe(expertOwner);
    expect(snapshot().steps.filter(step => step.step_id === "final_review")).toHaveLength(1);
    await close(review);
  }, 60_000);

  it.each(["missing", "rejected", "changed"] as const)("rejects a closure routing request with %s expert evidence", async situation => {
    await toImplementation(); await enter("implementation"); writeFileSync(join(repo, "value.txt"), "after\n"); report({ conclusion: "ready" });
    await validate(); await planner();
    if (situation !== "missing") await expert("result-1", situation === "rejected");
    const expertOwner = snapshot().runtime!.owners.final_reviewer;
    if (situation === "changed") writeFileSync(join(repo, "value.txt"), "after-changed\n");
    vi.stubEnv("CODEX_THREAD_ID", "executor-thread");
    await controller.startFlowStep({ flowInstanceId: id, stepId: "validation", reason: "Check closure reuse against actual current evidence.", agentToken: coordinator.agent_token });
    const receipt = await validate(situation === "changed" ? "result-2" : "result-1", "complete_gate", situation === "changed" ? "result-1" : undefined, [], { deferReport: true });
    const reportsBefore = snapshot().reports.length;
    expect(() => report({ conclusion: "passed", evidence_receipt_id: receipt.receipt_id, request_closure: true })).toThrow();
    expect(current().step_id).toBe("validation");
    expect(snapshot().reports).toHaveLength(reportsBefore);
    expect(snapshot().instance.status).not.toBe("completed");
    report({ conclusion: "passed", evidence_receipt_id: receipt.receipt_id });
    expect(current().step_id).toBe("final_review");
    if (expertOwner) expect(snapshot().runtime!.owners.final_reviewer).toBe(expertOwner);
  }, 60_000);

  it.each([false, true])("keeps selected UAT in one phase with optional guide=%s and a trusted user answer", async withGuide => {
    await toImplementation(); await enter("implementation"); writeFileSync(join(repo, "value.txt"), "after\n"); report({ conclusion: "ready" });
    await validate(); await planner("prepare"); await enter("uat");
    const guide = output("uat-guide");
    if (withGuide) writeFileSync(guide, "# UAT\nOpen the preview and check the changed value.\n");
    const attempt = current();
    const uatReport = { conclusion: "ready", access_details: "Open http://localhost:3000 and check the changed value." };
    expect(() => report(uatReport)).toThrow(/No declared transition/);
    expect(current().step_instance_id).toBe(attempt.step_instance_id);
    expect(() => controller.recordFlowDecision({ flowInstanceId: id, key: "uat_result", value: "approved", reason: "Worker claim", expectedRevision: snapshot().runtime!.revision })).toThrow(/conversation/);
    decision("uat_result", "approved");
    expect(current().step_instance_id).toBe(attempt.step_instance_id);
    expect(snapshot().runtime!.decisions.uat_result.step_instance_id).toBe(attempt.step_instance_id);
    expect(snapshot().runtime!.state.uat_completed).toBe(false);
    asAgent(attempt.agent_id!);
    report(uatReport, withGuide ? { uat_guide: guide } : undefined);
    const binding = snapshot().artifact_bindings.find(item => item.artifact_key === "uat_guide");
    expect(Boolean(binding)).toBe(withGuide);
    if (binding) expect(snapshot().runtime!.artifacts!.uat_guide.snapshot_path).not.toBe(binding.path);
    expect(snapshot().runtime!.state.uat_completed).toBe(true);
    expect(current().step_id).toBe("final_review");
  }, 60_000);

  it("requires a fresh user answer for a new UAT attempt and routes corrections and skips", async () => {
    await toImplementation(); await enter("implementation"); writeFileSync(join(repo, "value.txt"), "after\n"); report({ conclusion: "ready" });
    await validate(); await planner("prepare"); await enter("uat");
    const first = current();
    const uatReport = { conclusion: "ready", access_details: "Open http://localhost:3000 and check the changed value." };
    decision("uat_result", "changes_required");
    asAgent(first.agent_id!); report(uatReport);
    expect(current().step_id).toBe("implementation");
    expect(snapshot().runtime!.state.uat_completed).toBe(false);
    expect(() => decision("uat_result", "approved")).toThrow(/phase to be active/);
    // Revisit the unchanged result to isolate attempt freshness from evidence freshness.
    vi.stubEnv("CODEX_THREAD_ID", "executor-thread");
    await controller.startFlowStep({ flowInstanceId: id, stepId: "uat", reason: "Repeat the same selected test with a new answer.", agentToken: coordinator.agent_token });
    await enter("uat");
    const second = current();
    expect(second.step_instance_id).not.toBe(first.step_instance_id);
    expect(() => report(uatReport)).toThrow(/No declared transition/);
    expect(current().step_instance_id).toBe(second.step_instance_id);
    decision("uat_result", "skip");
    asAgent(second.agent_id!); report(uatReport);
    expect(current().step_id).toBe("final_review");
    expect(snapshot().runtime!.state.uat_completed).toBe(true);
  }, 60_000);

  it("returns a UAT preparation plan defect through analyst and human plan gates", async () => {
    await toImplementation(); await enter("implementation"); writeFileSync(join(repo, "value.txt"), "after\n"); report({ conclusion: "ready" });
    await validate(); await planner("prepare"); await enter("uat");
    report({ conclusion: "plan_changes_needed", access_details: "The approved plan omitted the required user access route." });
    expect(current().step_id).toBe("planning");
    expect(snapshot().runtime!.state.planner_approved).toBe(true);
    expect(snapshot().runtime!.state.uat_completed).toBe(false);
    await enter("planning"); writeFileSync(output("plan"), planText("Set value to after and define the user access route.")); report({ conclusion: "ready" });
    expect(current().step_id).toBe("plan_review");
    await reviewPlan("plan-2", "plan-1");
    expect(current().step_id).toBe("plan_approval");
  }, 60_000);
});
