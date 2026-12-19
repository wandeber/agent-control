export type LocalMailSource = "apple-mail" | "outlook";
export type MailSource = LocalMailSource | "microsoft";

export interface MailMessage {
  id: string;
  subject: string;
  preview?: string;
  sender: string;
  receivedAt: string;
  unread: boolean | null;
}

export interface MailConnection {
  id: string;
  label: string;
  source: MailSource;
  accountId?: string;
  enabled?: boolean;
  status: "ready" | "error";
  detail?: string;
  messages: MailMessage[];
}

export interface MailSnapshot {
  local: Array<{ source: LocalMailSource; enabled: boolean }>;
  connections: MailConnection[];
  providerAvailable: boolean;
  providerError?: string;
  localError?: string;
}

export interface MailMessageDetail {
  text: string | null;
  truncated?: boolean;
  nextOffset?: number;
}
