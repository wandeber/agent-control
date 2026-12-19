import type { RoomAudio, RoomTextMark } from "./types.js";

export type TelegramSignInStep = "phone" | "code" | "password" | "email" | "email-code";

export interface TelegramMessage {
  id: string;
  at: string;
  text: string;
  formatting?: RoomTextMark[];
  author?: string;
  outgoing: boolean;
  mention?: true;
  audio?: RoomAudio;
}

export interface TelegramChat {
  id: string;
  title: string;
  unread: number;
  protected: boolean;
  latest?: TelegramMessage;
}

export interface TelegramUnreadMessage {
  id: string;
  chatId: string;
  chatTitle: string;
  author: string;
  at: string;
  text: string;
  formatting?: RoomTextMark[];
  mention?: true;
  audio?: RoomAudio;
}

export interface TelegramUnreadSnapshot {
  status: "ready" | "partial" | "unavailable";
  messages: TelegramUnreadMessage[];
}

export interface TelegramSnapshot {
  status: "unavailable" | "setup" | "disconnected" | "connecting" | "sign-in" | "connected" | "error";
  revision: string;
  detail?: string;
  keychainAccessRequired?: boolean;
  step?: TelegramSignInStep;
  challenge?: string;
  account?: string;
  syncing?: boolean;
  chats: TelegramChat[];
  unread?: TelegramUnreadSnapshot;
}

export interface TelegramChatHistory {
  chatId: string;
  messages: TelegramMessage[];
}
