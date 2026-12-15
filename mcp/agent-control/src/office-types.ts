import type { AgentStatus } from "./core/agent-status.js";

export interface Member {
  definitionId: string;
  brief: string;
  stage: number;
}

export interface Department {
  id: string;
  name: string;
  goal: string;
  leadId: string;
  members: Member[];
}

export interface Company {
  id: string;
  revision: number;
  name: string;
  repo: string;
  goal: string;
  departments: Department[];
}

export interface Seat extends Member {
  name: string;
  agentId: string;
  resumed: boolean;
  finishedAt?: number;
  status: AgentStatus;
}

export interface Assignment {
  jobId: string;
  companyId: string;
  departmentId: string;
  runId: string;
  prompt: string;
  startedAt: number;
  status: "running" | "stopped" | "failed" | "completed" | "interrupted";
  members: Seat[];
  error?: string;
}

export interface OfficeSession {
  departmentId: string;
  definitionId: string;
  agentId: string;
  runId: string;
  status: AgentStatus;
}

export interface OfficeResult {
  name: string;
  text: string;
  truncated: boolean;
}

export interface OfficePost {
  id: number;
  companyId: string;
  from: string;
  to: string;
  author: string;
  text: string;
  createdAt: number;
  agentId?: string;
  jobId?: string;
  definitionId?: string;
  lead?: boolean;
  recipientId?: string;
  recipientLead?: boolean;
}

export interface OfficePendingMail {
  departmentId: string;
  definitionId: string;
  postId: number;
  count: number;
}
