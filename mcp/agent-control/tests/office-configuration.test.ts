import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AdapterRegistry } from "../src/adapters/registry.js";
import { AgentDefinitionService } from "../src/agent-definitions.js";
import { AgentDefinitionCatalog } from "../src/core/agent-definitions.js";
import { AgentController } from "../src/core/controller.js";
import { GroupService } from "../src/groups.js";
import { SqliteStore } from "../src/storage/sqlite-store.js";
import { handleOfficeConfigurationTool } from "../src/tools/office-configuration-tools.js";

let root: string;
let store: SqliteStore;
let controller: AgentController;
let offices: GroupService;
let memberId: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "office-configuration-"));
  store = new SqliteStore(join(root, "state.sqlite"));
  controller = new AgentController(store, new AdapterRegistry());
  const service = new AgentDefinitionService(controller, new AgentDefinitionCatalog(join(root, "catalog.json")));
  memberId = service.list().agents[0].definition_id;
  offices = new GroupService(store, service);
});

afterEach(async () => {
  await controller.dispose();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

function saveCompany() {
  return offices.save({
    name: "Fixture Company",
    repo: root,
    goal: "",
    departments: [{
      id: randomUUID(), name: "Planning", goal: "Original goal", leadId: memberId,
      members: [{ definitionId: memberId, brief: "Original brief", stage: 2 }]
    }]
  });
}

it("updates the supplied department field and preserves its other settings", () => {
  const company = saveCompany();
  const [department] = company.departments;
  const result = handleOfficeConfigurationTool(offices, "office_department_configure", {
    company_id: company.id, department_id: department.id, goal: ""
  });
  const expected = { ...department, goal: "" };
  expect(result).toMatchObject({ company: { revision: company.revision + 1 }, department: expected });
  expect(offices.getCompany(company.id).departments).toEqual([expected]);
  expect(store.listRuns()).toEqual([]);
});

it("rejects stale configuration revisions without applying the change", () => {
  const created = saveCompany();
  const current = offices.save({ ...created, goal: "Edited in the console" });
  expect(() => handleOfficeConfigurationTool(offices, "office_department_configure", {
    company_id: created.id, department_id: created.departments[0].id,
    expected_revision: created.revision, goal: "Stale goal"
  })).toThrow(expect.objectContaining({ reason: "conflict", details: { current_revision: current.revision } }));
  expect(offices.getCompany(created.id)).toEqual(current);
});

it("uses the existing guard against changing a working department", () => {
  const company = saveCompany();
  const [department] = company.departments;
  store.db.prepare(`insert into office_jobs values (?, ?, ?, ?, 'running', ?, '{}', '[]', null)`)
    .run(randomUUID(), company.id, department.id, Date.now(), process.pid);

  expect(() => handleOfficeConfigurationTool(offices, "office_department_configure", {
    company_id: company.id, department_id: department.id, goal: "New goal"
  })).toThrow(expect.objectContaining({ reason: "conflict", message: expect.stringMatching(/finish/) }));
  expect(offices.getCompany(company.id)).toEqual(company);
});
