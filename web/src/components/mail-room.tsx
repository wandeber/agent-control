import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown, Mail, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useState, type RefObject } from "react";
import type { LocalMailSource, MailConnection, MailMessageDetail, MailRoomState } from "@/lib/mail-room";
import { roomRequest } from "@/lib/room-request";
import type { MailConsoleIntent, MailConsoleTarget } from "../../../mcp/agent-control/src/office-console-protocol";
import { MicrosoftConnect, MicrosoftDisconnect } from "./microsoft-connect";
import { City } from "./office-city";
import { OfficeFloor } from "./office-exterior";
import styles from "./mail-room.module.css";

const sourceLabels = {
  "apple-mail": "Apple Mail",
  outlook: "Outlook for Mac",
  microsoft: "Microsoft",
} as const;

function recentMail(connections: MailConnection[]) {
  return connections.flatMap(connection => connection.messages.map(message => ({ connection, message })))
    .sort((left, right) => Date.parse(right.message.receivedAt) - Date.parse(left.message.receivedAt));
}

interface MailConsoleControl {
  intent?: MailConsoleIntent;
  finishMail?: (id: string, message?: string) => void;
  mailReader?: RefObject<string | undefined>;
}

export function MailRoom({ room, onBack, message, intent, finishMail, mailReader }: {
  room: MailRoomState; onBack: () => void; message?: MailConsoleTarget;
} & MailConsoleControl) {
  const { query, refresh } = room;
  const { refetch } = query;
  const reload = useCallback(() => refetch(), [refetch]);
  const [selectedAccount, setSelectedAccount] = useState(message?.connectionId ?? "");
  const [selectedMessage, setSelectedMessage] = useState(message?.messageId ?? "");
  const [readerCommand, setReaderCommand] = useState<MailConsoleIntent>();
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const snapshot = query.data;
  const configuredConnections = snapshot?.connections ?? [];
  const connections = configuredConnections.filter(item => item.enabled !== false);
  const chosen = connections.find(item => item.id === selectedAccount);
  const visible = chosen ? [chosen] : connections;
  const messages = recentMail(visible);
  const opened = messages.find(item => item.message.id === selectedMessage);
  const failed = query.error ?? refresh.error;
  const fetching = query.isFetching || refresh.isPending;

  useEffect(() => {
    if (!intent) return;
    let active = true;
    void refetch().then(({ data, isError }) => {
      if (!active) return;
      const { connectionId, messageId } = intent.target;
      if (Date.now() >= intent.expiresAt || document.visibilityState !== "visible") {
        finishMail?.(intent.id, "The desktop did not open Mail before this command expired.");
      } else if (isError || !data?.connections.some(account => account.enabled !== false && account.id === connectionId &&
          account.messages.some(message => message.id === messageId))) {
        finishMail?.(intent.id, "The message is no longer available in this Inbox.");
      } else {
        setSelectedAccount(connectionId);
        setSelectedMessage(messageId);
        setReaderCommand(intent);
        setConnectionsOpen(false);
      }
    });
    return () => { active = false; };
  }, [intent, refetch, finishMail]);

  function chooseMessage(id: string) {
    if (intent) finishMail?.(intent.id, "The Mail selection changed before confirmation.");
    setReaderCommand(undefined);
    setSelectedMessage(id);
  }

  return <main className="office-shell" data-view="offices">
    <City/>
    <div className="office-scene">
      <div className={`office-content ${styles.scene}`}>
        <section className={styles.building} aria-label="Mail room">
          <OfficeFloor sign={null}>
            <div className={styles.room}>
              <header className={styles.header}>
                <button className="office-icon" type="button" title="Back to Building" aria-label="Back to Building" onClick={onBack}><ArrowLeft size={18}/></button>
                <h1><Mail size={22} aria-hidden="true"/>Mail</h1>
                <button className="office-icon" type="button" title="Refresh Mail" aria-label="Refresh Mail" disabled={fetching}
                  onClick={() => refresh.mutate()}><RefreshCw className={fetching ? "animate-spin" : undefined} size={17}/></button>
                <button className="office-btn" type="button" aria-expanded={connectionsOpen} aria-controls="mail-connections"
                  onClick={() => setConnectionsOpen(!connectionsOpen)}>Connections <ChevronDown size={14}/></button>
              </header>
              {snapshot && connectionsOpen && <section id="mail-connections" className={styles.settings} aria-label="Mail connections">
                {snapshot.local.length > 0 && <div>
                  <h2>Local macOS apps</h2>
                  <p>Open the mail app first. Connecting may ask macOS for Automation permission.</p>
                  {snapshot.local.map(item => <LocalConnection key={item.source} {...item} reload={reload}/>)}
                </div>}
                <div>
                  <h2>Microsoft accounts</h2>
                  {configuredConnections.map(item => item.accountId && <MicrosoftDisconnect key={item.id} service="mail"
                    id={item.accountId} label={item.label} onDisconnected={reload}
                    mailAvailability={{ enabled: item.enabled !== false, onChanged: reload }}/>)}
                  {snapshot.providerAvailable ? <MicrosoftConnect service="mail" onConnected={reload}/>
                    : <p>Microsoft sign-in is unavailable on this build.</p>}
                </div>
              </section>}
              <div className={styles.toolbar}>
                {connections.length > 1 && <select aria-label="Mail account" value={chosen?.id ?? ""} onChange={event => {
                  setSelectedAccount(event.target.value);
                  chooseMessage("");
                }}>
                  <option value="">All Inboxes</option>
                  {connections.map(item => <option key={item.id} value={item.id}>{item.label} · {sourceLabels[item.source]}</option>)}
                </select>}
                <span>Read-only · Checks every 15 minutes</span>
              </div>
              <div className={styles.content}>
                {query.isPending && <p role="status">Loading Mail…</p>}
                {failed && <p role="alert">{failed.message}</p>}
                {snapshot?.localError && <p role="alert">{snapshot.localError}</p>}
                {snapshot?.providerError && <p role="alert">{snapshot.providerError}</p>}
                {visible.filter(item => item.detail).map(item => <p role="status" key={item.id}><strong>{item.label}</strong> · {item.detail}</p>)}
                {snapshot && !connections.length && <div className={styles.empty}>
                  <Mail size={28} aria-hidden="true"/>
                  <p>Connect an Inbox to see recent mail.</p>
                  {!connectionsOpen && <button className="office-btn primary" type="button" onClick={() => setConnectionsOpen(true)}>Choose a connection</button>}
                </div>}
                {visible.some(item => item.status === "ready") && !messages.length && <p>No recent mail in the selected Inbox.</p>}
                {opened ? <article className={styles.reader} aria-label="Message">
                  <header>
                    <div><h2>{opened.message.subject || "No subject"}</h2>
                      <p>{opened.message.sender || "Unknown sender"} · {opened.connection.label}</p>
                    </div>
                    <button className="office-icon" type="button" title="Back to Inbox" aria-label="Back to Inbox" onClick={() => chooseMessage("")}><X size={18}/></button>
                  </header>
                  <MessageBody key={readerCommand?.id ?? opened.message.id} id={opened.message.id}
                    intent={readerCommand} finishMail={finishMail} mailReader={mailReader}/>
                </article> : messages.length > 0 && <ol className={styles.messages}>{messages.map(({ connection, message }) => <li key={message.id}>
                  <button type="button" onClick={() => chooseMessage(message.id)}>
                    <div className={styles.messageTop}>
                      {message.unread && <span className={styles.unread} role="img" aria-label="Unread"/>}
                      <strong>{message.subject || "No subject"}</strong>
                      <time dateTime={message.receivedAt}>{new Date(message.receivedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
                    </div>
                    <small>{message.sender || "Unknown sender"} · {connection.label} · {sourceLabels[connection.source]}</small>
                  </button>
                </li>)}</ol>}
              </div>
            </div>
          </OfficeFloor>
        </section>
      </div>
    </div>
  </main>;
}

function MessageBody({ id, intent, finishMail, mailReader }: { id: string } & MailConsoleControl) {
  const query = useInfiniteQuery({
    queryKey: ["desktop", "mail-message", id, intent?.id],
    queryFn: ({ signal, pageParam }) => roomRequest<MailMessageDetail>("mail",
      `/messages/${id}${pageParam ? `/body/${pageParam}` : ""}`, "GET", undefined, signal),
    initialPageParam: 0,
    getNextPageParam: (lastPage, _pages, offset) => lastPage.nextOffset && lastPage.nextOffset > offset ? lastPage.nextOffset : undefined,
    gcTime: 0, retry: false,
  });
  const [confirmed, setConfirmed] = useState(false);
  const loaded = query.data?.pages[0];
  const expired = !!intent && !confirmed && Date.now() >= intent.expiresAt;
  useEffect(() => {
    if (!intent || confirmed || (!query.isError && !loaded)) return;
    if (expired || query.isError || loaded?.text == null) {
      finishMail?.(intent.id, expired ? "The Mail reader did not load the message before the command expired."
        : "The Mail reader could not display a plain-text body for this message.");
      return;
    }
    if (mailReader) mailReader.current = intent.id;
    setConfirmed(true);
    finishMail?.(intent.id);
  }, [intent, confirmed, expired, query.isError, loaded, finishMail, mailReader]);
  useEffect(() => () => {
    if (mailReader?.current === intent?.id && mailReader) mailReader.current = undefined;
  }, [intent, mailReader]);
  if (expired) return <p role="status">The command expired. Open this message again from the Inbox.</p>;
  if (query.isPending) return <p role="status">Loading message…</p>;
  if (query.isError && !loaded) return <p role="alert">{query.error.message}</p>;
  const text = query.data?.pages.map(page => page.text ?? "").join("");
  return <>
    {text ? <p tabIndex={0} className={styles.body}>{text}</p> : <p>No plain-text body is available.</p>}
    {query.isFetchNextPageError && <p role="alert">{query.error.message}</p>}
    {query.hasNextPage && <button className="office-btn" type="button" disabled={query.isFetchingNextPage}
      onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? "Loading…" : "Continue reading"}</button>}
  </>;
}

function LocalConnection({ source, enabled, reload }: { source: LocalMailSource; enabled: boolean; reload: () => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function change(method: "POST" | "DELETE") {
    setPending(true);
    setError("");
    try {
      await roomRequest("mail", `/local/${source}`, method);
      reload();
    } catch (failure) { setError((failure as Error).message); }
    finally { setPending(false); }
  }
  return <div className={styles.account}>
    <span>{sourceLabels[source]}</span>
    <div className={styles.actions}>
      <button className="office-btn" disabled={pending} type="button" onClick={() => void change("POST")}>{enabled ? "Reconnect" : "Connect"}</button>
      {enabled && <button className="office-btn" disabled={pending} type="button" onClick={() => void change("DELETE")}>Disconnect</button>}
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}
