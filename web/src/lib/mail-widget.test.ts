import { expect, test } from "vitest";
import type { MailConnection } from "./mail-room";
import { mailWidgetFeed, readMailWidgetPreferences } from "./mail-widget";

test("replaces a locally seen email within the saved limit without changing mailbox status", () => {
  const messages = Array.from({ length: 11 }, (_, index) => ({
    id: index.toString(16).padStart(64, "0"), subject: `Message ${index}`, sender: "Test Sender",
    receivedAt: new Date(Date.UTC(2026, 11, 17, 0, index)).toISOString(), unread: true,
  }));
  const connections: MailConnection[] = [
    { id: "apple-mail", label: "Personal", source: "apple-mail", status: "ready", messages: messages.slice(0, 6) },
    { id: "microsoft", label: "Work", source: "microsoft", status: "ready", messages: messages.slice(6) },
  ];
  const initial = mailWidgetFeed(connections, readMailWidgetPreferences(null));
  expect(initial.messages.map(({ message }) => message.id)).toEqual(messages.slice(1).reverse().map(message => message.id));

  const [{ message: dismissed }] = initial.messages;
  const saved = readMailWidgetPreferences(JSON.stringify({ limit: 3, seen: [dismissed.id] }));
  const pending = mailWidgetFeed(connections, saved);

  expect(pending.messages.map(({ message }) => message.id)).toEqual(messages.slice(7, 10).reverse().map(message => message.id));
  expect(pending.unreadCount).toBe(10);
  expect(dismissed.unread).toBe(true);
});
