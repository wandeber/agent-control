import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { DeviceSignIn, SignInResult } from "@/lib/teams-room";
import { roomRequest } from "@/lib/room-request";
import styles from "./teams-room.module.css";

type Service = "teams" | "mail" | "calendar";
type AvailableMicrosoftAccount = {
  id: string;
  label: string;
  kind?: "microsoft" | "local-teams";
  sources?: Service[];
};
type LinkResult = Extract<SignInResult, { status: "connected" }> | { status: "consent-required"; signIn: DeviceSignIn };

const availableAccountsKey = ["desktop", "microsoft-accounts", "available"] as const;
const serviceLabels: Record<Service, string> = { teams: "Teams", mail: "Mail", calendar: "Calendar" };

export function MicrosoftDisconnect({ service, id, label, onDisconnected, mailAvailability }: {
  service: Service;
  id: string;
  label?: string;
  onDisconnected: () => void | Promise<unknown>;
  mailAvailability?: { enabled: boolean; onChanged: () => void | Promise<unknown> };
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const connectionPath = `/connections/${encodeURIComponent(id)}`;

  async function change(action: "disconnect" | "toggle") {
    setPending(true);
    setError("");
    try {
      if (action === "toggle" && mailAvailability) {
        await roomRequest("mail", `${connectionPath}/enabled`, "POST", { enabled: !mailAvailability.enabled });
        await mailAvailability.onChanged();
      } else {
        await roomRequest(service, connectionPath, "DELETE");
        await onDisconnected();
      }
      void queryClient.invalidateQueries({ queryKey: availableAccountsKey });
    } catch (failure) { setError((failure as Error).message); }
    finally { setPending(false); }
  }

  return <div className={styles.account}>
    {label && <span>{label}</span>}
    {mailAvailability && <button className="office-btn" type="button" role="switch" aria-checked={mailAvailability.enabled} disabled={pending}
      aria-label={label ? `Use in Mail: ${label}` : "Use in Mail"} onClick={() => void change("toggle")}>
      Use in Mail <span aria-hidden="true">{mailAvailability.enabled ? "· On" : "· Off"}</span>
    </button>}
    <button className="office-btn" type="button" disabled={pending}
      aria-label={label ? `Disconnect ${label} from ${serviceLabels[service]}` : undefined} onClick={() => void change("disconnect")}>
      Disconnect
    </button>
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function MicrosoftConnect({ service, onConnected }: { service: Service; onConnected: () => void | Promise<unknown> }) {
  const queryClient = useQueryClient();
  const availableAccounts = useQuery({
    queryKey: [...availableAccountsKey, service],
    queryFn: ({ signal }) => roomRequest<AvailableMicrosoftAccount[]>(service, "/available", "GET", undefined, signal),
    retry: false,
  });
  const onConnectedRef = useRef(onConnected);
  useEffect(() => { onConnectedRef.current = onConnected; }, [onConnected]);
  const [setup, setSetup] = useState<AvailableMicrosoftAccount | "new">();
  const [clientId, setClientId] = useState("");
  const [tenant, setTenant] = useState("");
  const [notifications, setNotifications] = useState(false);
  const [flow, setFlow] = useState<{ device: DeviceSignIn; accountLabel?: string }>();
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const [complete, setComplete] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const finish = useCallback(async () => {
    setStarting(true);
    setComplete(true);
    setFlow(undefined);
    setSetup(undefined);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: availableAccountsKey }),
        onConnectedRef.current(),
      ]);
    } finally {
      if (mounted.current) setStarting(false);
    }
  }, [queryClient]);
  const signInId = flow?.device.id;
  const intervalMs = flow?.device.intervalMs;
  useEffect(() => {
    if (!signInId || intervalMs === undefined) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await roomRequest<SignInResult>(service, `/sign-in/${signInId}`, "POST", undefined, abort.signal);
        if (abort.signal.aborted) return;
        if (result.status === "pending") timer = setTimeout(poll, result.intervalMs);
        else await finish();
      } catch (failure) {
        if (!abort.signal.aborted) { setError((failure as Error).message); setFlow(undefined); }
      }
    };
    timer = setTimeout(poll, intervalMs);
    return () => {
      abort.abort();
      clearTimeout(timer);
      void roomRequest(service, `/sign-in/${signInId}`, "DELETE").catch(() => undefined);
    };
  }, [signInId, intervalMs, service, finish]);

  function showSignIn(device: DeviceSignIn, accountLabel?: string) {
    if (mounted.current) setFlow({ device, accountLabel });
    else void roomRequest(service, `/sign-in/${device.id}`, "DELETE").catch(() => undefined);
  }

  function chooseSetup(account: AvailableMicrosoftAccount | "new") {
    setSetup(account);
    setError("");
    setComplete(false);
  }

  async function useAccount(account: AvailableMicrosoftAccount) {
    if (account.kind === "local-teams") {
      chooseSetup(account);
      return;
    }
    setSetup(undefined);
    setStarting(true);
    setError("");
    setComplete(false);
    try {
      const result = await roomRequest<LinkResult>(service, `/link/${encodeURIComponent(account.id)}`, "POST");
      if (result.status === "consent-required") showSignIn(result.signIn, account.label);
      else if (mounted.current) await finish();
    } catch (failure) {
      if (mounted.current) setError((failure as Error).message);
    } finally {
      if (mounted.current) setStarting(false);
    }
  }

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStarting(true);
    setError("");
    setComplete(false);
    const localAccount = setup === "new" ? undefined : setup;
    try {
      const started = await roomRequest<DeviceSignIn>(service, "/sign-in", "POST", { clientId: clientId.trim(), tenant: tenant.trim() || "organizations",
        ...(localAccount ? { localAccountId: localAccount.id } : {}),
        ...(service === "calendar" && notifications ? { calendarNotifications: true } : {}) });
      showSignIn(started, localAccount?.label);
    } catch (failure) {
      if (mounted.current) setError((failure as Error).message);
    } finally {
      if (mounted.current) setStarting(false);
    }
  }
  const roomLabel = serviceLabels[service];
  return <>
    {flow && <div className={styles.device}>
      <p>{flow.accountLabel ? `Enter this code on Microsoft's sign-in page and choose the account you use for ${flow.accountLabel}.`
        : `Enter this code on Microsoft's sign-in page and choose your ${service === "teams" ? "work or school " : ""}account.`}</p>
      <strong>{flow.device.userCode}</strong>
      <a target="_blank" rel="noopener noreferrer" href={flow.device.verificationUrl}>Open Microsoft sign-in <ExternalLink size={14}/></a>
      <button className="office-btn" type="button" onClick={() => setFlow(undefined)}><X size={15}/>Cancel</button>
    </div>}
    {!flow && !setup && <>
      {availableAccounts.isPending && <p role="status">Checking for available accounts…</p>}
      {availableAccounts.isError && <p role="status">Available accounts could not be loaded.</p>}
      {!!availableAccounts.data?.length && <ul aria-label="Available Microsoft accounts">
        {availableAccounts.data.map(item => <li key={item.id} className={styles.account}>
          <span>{item.label}</span>
          {item.kind === "local-teams" ? <small>Local Teams connection · Microsoft sign-in required</small>
            : !!item.sources?.length && <small>{item.sources.map(source => serviceLabels[source]).join(" · ")}</small>}
          <button className="office-btn" disabled={starting} type="button"
            aria-label={`Use in ${roomLabel}: ${item.label}`} onClick={() => void useAccount(item)}>Use in {roomLabel}</button>
        </li>)}
      </ul>}
      <div className={styles.account}>
        <button className="office-btn" type="button" disabled={starting} onClick={() => chooseSetup("new")}>Add Microsoft account</button>
      </div>
    </>}
    {!flow && setup && <form className={styles.signIn} onSubmit={start}>
      {setup !== "new" && <p>Use your {setup.label} account for {roomLabel}. Enter the application ID for an approved Microsoft Entra public client.</p>}
      <label>Entra application ID<input required value={clientId} onChange={event => setClientId(event.target.value)} autoComplete="off"/></label>
      <label>Tenant ID <small>{service === "teams" ? "(optional for multitenant apps)" : "(use common for personal accounts)"}</small><input value={tenant} placeholder="organizations" onChange={event => setTenant(event.target.value)} autoComplete="off"/></label>
      {service === "calendar" && <label><span><input type="checkbox" checked={notifications} onChange={event => setNotifications(event.target.checked)} /> Allow live updates</span>
        <small>Grants full read access to calendar events. Turn on delivery separately in Live updates.</small></label>}
      <div className={styles.account}>
        <button className="office-btn" type="submit" disabled={starting}>{starting ? "Starting sign-in…" : "Start Microsoft sign-in"}</button>
        <button className="office-btn" type="button" disabled={starting} onClick={() => { setSetup(undefined); setError(""); }}>Back to accounts</button>
      </div>
      <p>Use a public client app with delegated {service === "teams" ? "Chat.Read" : service === "mail" ? "Mail.Read" : notifications ? "Calendars.Read" : "Calendars.ReadBasic"} and User.Read permissions.</p>
    </form>}
    {complete && <p role="status">Microsoft account connected.</p>}
    {error && <p role="alert">{error}</p>}
  </>;
}
