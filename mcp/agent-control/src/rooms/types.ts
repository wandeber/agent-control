/** A local, read-only room snapshot. Providers normalize their payloads before serving it. */
export interface RoomImage {
  mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  base64: string;
  alt: string;
}

export interface RoomAudio {
  id: string;
  name: string;
  duration?: number;
}

export type RoomTextStyle = "bold" | "italic" | "underline" | "strike" | "code" | "quote" | "mention" | "spoiler";
/** UTF-16 offsets into the normalized plain-text body. */
export type RoomTextMark = { start: number; end: number } & (
  { style: RoomTextStyle } | { style: "link"; href: string }
);

export type RoomAttachment = { kind: "image"; image?: RoomImage } | { kind: "file"; name: string }
  | { kind: "audio"; audio: RoomAudio };

export interface RoomMessage {
  id: string;
  conversation: { name: string; kind: "chat" | "channel" };
  author: string;
  createdAt: string;
  text: string;
  formatting?: RoomTextMark[];
  mention: boolean;
  /** null means the source could not establish the signed-in user's read state. */
  unread: boolean | null;
  fromSelf?: true;
  attachments?: RoomAttachment[];
  excerpt?: boolean;
  image?: RoomImage;
}

export type MicrosoftService = "teams" | "calendar" | "mail";

export interface MicrosoftAccountCandidate {
  id: string;
  label: string;
  kind: "microsoft" | "local-teams";
  sources: MicrosoftService[];
}

export interface RoomConnection {
  accountLabel?: string;
  id: string;
  label: string;
  mode: "local" | "provider";
  status: "ready" | "partial" | "unavailable" | "reauthorize";
  detail?: string;
  messages: RoomMessage[];
  mentions: RoomMessage[];
}

export interface RoomSnapshot {
  room: "teams";
  connections: RoomConnection[];
  local: { status: "configured" | "missing" | "invalid"; configPath: string };
  providerAvailable: boolean;
  providerError?: string;
}

export interface DeviceSignIn {
  id: string;
  userCode: string;
  verificationUrl: string;
  expiresAt: number;
  intervalMs: number;
}

export type SignInResult = { status: "pending"; intervalMs: number } | { status: "connected"; connectionId: string };
