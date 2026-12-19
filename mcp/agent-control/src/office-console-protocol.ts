export type OfficeConsoleTarget =
  | { view: "building"; companyId?: string }
  | { view: "department"; companyId: string; departmentId: string }
  | { view: "agent_chat"; companyId: string; conversationId: string }
  | { view: "company_chat"; companyId?: string };

export type MailConsoleTarget = { messageId: string; connectionId: string };
export type MailConsoleIntent = { id: string; expiresAt: number; target: MailConsoleTarget };
