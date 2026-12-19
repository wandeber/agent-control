import { z } from "zod";
import type { MailConsoleTarget } from "./office-console-protocol.js";
import type { MailSnapshot } from "./rooms/mail-types.js";

const reference = z.string().trim().min(1).max(200);
export const mailDestinationSchema = z.union([
  z.object({ message_id: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({
    subject: reference.optional(), sender: reference.optional(), account: reference.optional(),
    received_on: z.string().date().optional(),
  }).strict().refine(input => input.subject || input.sender || input.received_on, "Specify the subject, sender or date."),
]);
export type MailDestination = z.infer<typeof mailDestinationSchema>;

export type MailResolution =
  | { target: MailConsoleTarget }
  | { status: "mail_not_found"; message: string }
  | { status: "ambiguous_mail"; message: string; total_matches: number; candidates: Array<{
      message_id: string; account_id: string; account: string; source: string; subject: string; sender: string; received_at: string;
    }> };

const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase();
const includes = (value: string, match?: string) => !match || normalize(value).includes(normalize(match));
function localDate(value: string) {
  const date = new Date(value);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(number => String(number).padStart(2, "0")).join("-");
}

export function resolveMailDestination(input: MailDestination, snapshot: MailSnapshot): MailResolution {
  const matches = snapshot.connections.filter(account => account.status === "ready" && account.enabled !== false)
    .flatMap(account => account.messages.flatMap(message => {
      const match = "message_id" in input ? message.id === input.message_id
        : (!input.account || account.id === input.account || includes(account.label, input.account)) &&
          includes(message.subject, input.subject) && includes(message.sender, input.sender) &&
          (!input.received_on || localDate(message.receivedAt) === input.received_on);
      return match ? [{ account, message }] : [];
    }));
  if (!matches.length) return { status: "mail_not_found", message: "No message matched in the recent Inbox sample of enabled mail accounts." };
  if (matches.length > 1) return {
    status: "ambiguous_mail", message: "Several messages matched. Ask the user which one, then use its exact message_id or narrow the search.",
    total_matches: matches.length,
    candidates: matches.sort((left, right) => Date.parse(right.message.receivedAt) - Date.parse(left.message.receivedAt)).slice(0, 6)
      .map(({ account, message }) => ({ message_id: message.id, account_id: account.id, account: account.label.slice(0, 120),
        source: account.source, subject: message.subject.slice(0, 200), sender: message.sender.slice(0, 120), received_at: message.receivedAt })),
  };
  return { target: { messageId: matches[0].message.id, connectionId: matches[0].account.id } };
}
