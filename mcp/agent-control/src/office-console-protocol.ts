export type OfficeConsoleTarget =
  | { view: "building"; companyId?: string }
  | { view: "department"; companyId: string; departmentId: string }
  | { view: "agent_chat"; companyId: string; conversationId: string }
  | { view: "company_chat"; companyId?: string };
