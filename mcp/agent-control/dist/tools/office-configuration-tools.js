import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ControllerError } from "../core/errors.js";
import { objectSchema, stringProperty } from "./json-schema.js";
const id = z.string().uuid();
const name = z.string().trim().min(1).max(80);
const goal = z.string().trim().max(4000).optional();
const memberSchema = z.object({
    definition_id: id,
    brief: z.string().trim().max(4000).optional(),
    stage: z.number().int().min(1).max(16).optional()
}).strict();
const departmentSchema = z.object({
    name,
    goal,
    lead_id: id.optional(),
    members: z.array(memberSchema).min(1).max(16)
}).strict();
const companyListSchema = z.object({}).strict();
const companyCreateSchema = z.object({
    name,
    repo_dir: z.string().trim().min(1),
    goal,
    departments: z.array(departmentSchema).min(1).max(24)
}).strict();
const departmentConfigureSchema = departmentSchema.partial().extend({
    company_id: id,
    department_id: id.optional(),
    expected_revision: z.number().int().positive().optional()
}).superRefine(({ department_id, name, goal, lead_id, members }, context) => {
    if (!department_id && (!name || !members)) {
        context.addIssue({ code: "custom", message: "Provide a name and members to create a department." });
    }
    else if (department_id && name === undefined && goal === undefined && lead_id === undefined && members === undefined) {
        context.addIssue({ code: "custom", message: "Provide at least one department field to update." });
    }
});
const uuidProperty = (description) => ({ ...stringProperty(description), format: "uuid" });
const goalProperty = { ...stringProperty("Saved goal. Defaults to empty for a new company or department."), maxLength: 4000 };
const nameProperty = (description) => ({ ...stringProperty(description), minLength: 1, maxLength: 80 });
const memberProperties = {
    definition_id: uuidProperty("Fetch a stable ID from agent_definition_list."),
    brief: { ...stringProperty("Saved assignment brief. Defaults to empty."), maxLength: 4000 },
    stage: { type: "integer", minimum: 1, maximum: 16, description: "Team execution stage. Defaults to 1." }
};
const departmentProperties = {
    name: nameProperty("Department name. Must be distinct within the company."),
    goal: goalProperty,
    lead_id: uuidProperty("Definition ID of one member. Defaults to the first member for a new department. Supply a new lead if replacing the current lead in the roster."),
    members: {
        type: "array", minItems: 1, maxItems: 16, items: objectSchema(memberProperties, ["definition_id"]),
        description: "Ordered list of distinct saved definitions. Providing members replaces the department's roster."
    }
};
export const OFFICE_CONFIGURATION_TOOLS = [
    {
        name: "office_company_list",
        description: "List saved companies and their departments, IDs, revisions and member rosters.",
        inputSchema: objectSchema({}),
        annotations: { readOnlyHint: true },
        schema: companyListSchema
    },
    {
        name: "office_company_create",
        description: "Create a company for an existing local project with at least one staffed department. Saves the office configuration without starting work.",
        inputSchema: objectSchema({
            name: nameProperty("Company name."),
            repo_dir: stringProperty("Existing absolute project directory on the Agent Control host."),
            goal: goalProperty,
            departments: { type: "array", minItems: 1, maxItems: 24, items: objectSchema(departmentProperties, ["name", "members"]) }
        }, ["name", "repo_dir", "departments"]),
        annotations: { destructiveHint: false },
        schema: companyCreateSchema
    },
    {
        name: "office_department_configure",
        description: "Create a department by supplying name and members, or update an existing department by supplying department_id and the fields to change. Saves the office configuration without starting work.",
        inputSchema: objectSchema({
            company_id: uuidProperty("Company ID from office_company_list or office_company_create."),
            department_id: uuidProperty("Set the ID to edit an existing department. Omit to create a department."),
            expected_revision: { type: "integer", minimum: 1, description: "Company revision to check before applying the change, if supplied." },
            ...departmentProperties
        }, ["company_id"]),
        schema: departmentConfigureSchema
    }
];
function parse(schema, input) {
    const parsed = schema.safeParse(input);
    if (!parsed.success)
        throw new ControllerError(parsed.error.issues[0].message, "validation");
    return parsed.data;
}
function toMember({ definition_id, brief = "", stage = 1 }) {
    return { definitionId: definition_id, brief, stage };
}
function newDepartment({ name, goal = "", lead_id, members }) {
    return { id: randomUUID(), name, goal, leadId: lead_id ?? members[0].definition_id, members: members.map(toMember) };
}
function configureDepartment(offices, input) {
    const { company_id, department_id, expected_revision, ...patch } = input;
    const current = offices.getCompany(company_id);
    if (expected_revision !== undefined && expected_revision !== current.revision) {
        throw new ControllerError("The company changed. Reload and try again.", "conflict", { current_revision: current.revision });
    }
    let index = current.departments.length;
    if (department_id) {
        index = current.departments.findIndex(department => department.id === department_id);
        if (index < 0)
            throw new ControllerError("Department not found in this company.", "not_found");
        const department = current.departments[index];
        current.departments[index] = {
            ...department,
            name: patch.name ?? department.name,
            goal: patch.goal ?? department.goal,
            leadId: patch.lead_id ?? department.leadId,
            members: patch.members?.map(toMember) ?? department.members
        };
    }
    else {
        current.departments.push(newDepartment(parse(departmentSchema, patch)));
    }
    const company = offices.save(current);
    return { company, department: company.departments[index] };
}
export function handleOfficeConfigurationTool(offices, name, input) {
    switch (name) {
        case "office_company_list": {
            parse(companyListSchema, input);
            const { companies } = offices.list();
            return { companies };
        }
        case "office_company_create": {
            const { name, repo_dir, goal = "", departments } = parse(companyCreateSchema, input);
            const company = offices.save({ name, repo: repo_dir, goal, departments: departments.map(newDepartment) });
            return { company };
        }
        case "office_department_configure":
            return configureDepartment(offices, parse(departmentConfigureSchema, input));
        default:
            throw new ControllerError(`Unknown office configuration tool: ${name}`, "not_found");
    }
}
