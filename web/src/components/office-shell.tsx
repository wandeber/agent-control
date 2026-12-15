"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ArrowRight, Building2, ChartNoAxesColumn, Check, ChevronDown, CircleStop, CopyPlus, Crown, Folder,
  History, Menu, MessagesSquare, Network, Pencil, MessageCircle, Plus, Radio, SquarePen, SendHorizontal, Users, X, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { fetchAgentDefinitions } from "@/lib/api";
import { activityTree, conversationKey, elapsed, stateNames, type ActivityBranch, type ActivityDelivery, type ActivityItem } from "@/lib/activity";
import { activityProjectId, commonCompanyId, commonOffice, copyCompany, departmentSignal, deskPauseMs, newDepartment, office, officePose, type Assignment, type Company, type CompanyDraft,
  type Channel, type Department, type OfficeProject, type ThreadSummary, type OfficeState } from "@/lib/office";
import { NewChat } from "./conversation";
import type { ChatReceipt } from "@/lib/chat";
import { AgentCharacter, useAgentAppearances } from "./agent-character";
import { ActivityDetail, useActivitySnapshot } from "./activity-shell";
import { CommonOffice, CommonRoster, projectWindow } from "./office-common";
import { useConsoleSelection } from "./console-selection";
import { OfficeConversations, channelLabel, channelName } from "./office-communications";
import { isVisit, PaperFlights, useExchanges, type Exchange } from "./office-exchanges";
import { City } from "./office-city";
import { DepartmentWindow, Facade, LightKey, OfficeFloor } from "./office-exterior";
import { useOfficeZoom } from "./office-zoom";
import { OfficeLines } from "./office-lines";
import { AssignDialog, CompanyEditor, OfficeDialog } from "./office-forms";
import { useOfficePresence } from "./office-presence";
import { OfficeScene, type SceneMember } from "./office-scene";
import { OfficeUsage, OfficeUsageBillboard, type OfficeUsageSelection } from "./office-usage";
import type { BrowserOfficeControl } from "./browser-office-control";

type Modal =
  | { kind:"generalChats" }
  | { kind:"agentChat"; item: ActivityItem }
  | { kind:"directory"; all:boolean }
  | { kind:"newChat"; department?: Department }
  | { kind:"edit";draft:CompanyDraft;title:string;startAt:number }
  | ({ kind:"channels" } & Channel)
  | { kind:"assign";departmentId?:string }
  | { kind:"history";departmentId?:string }
  | { kind:"stop";jobId:string };
const selectedKey = "agent-control.office.company";
const directoryKey = ["office","companies"];
const home = (repo:string) => repo.split("/").filter(Boolean).at(-1) ?? repo;

function MenuButton({label, trigger, children, className = ""}: {
  label:string; trigger:ReactNode; children:ReactNode; className?:string;
}) {
  const [expanded,setExpanded] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!expanded) return;
    const dismiss = (event:Event) => {
      if (!wrapper.current?.contains(event.target as Node)) setExpanded(false);
    };
    const close = (event:KeyboardEvent) => {
      if (event.key === "Escape") { setExpanded(false); toggle.current?.focus(); }
    };
    document.addEventListener("pointerdown",dismiss);
    document.addEventListener("focusin",dismiss);
    document.addEventListener("keydown",close);
    return () => {
      document.removeEventListener("pointerdown",dismiss);
      document.removeEventListener("focusin",dismiss);
      document.removeEventListener("keydown",close);
    };
  },[expanded]);
  return <div ref={wrapper} className={"office-menu " + className}>
    <button ref={toggle} type="button" aria-label={label} title={label} aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{trigger}</button>
    {expanded && <div className="office-popover" onClick={event => {
      if ((event.target as Element).closest("button")) { toggle.current?.focus(); setExpanded(false); }
    }}>{children}</div>}
  </div>;
}

function TeamHistory({company,jobs,departmentId,onOpen,onClose}: {
  company:Company; jobs:Assignment[]; departmentId?:string; onOpen:(runId:string,agentId:string)=>void; onClose:()=>void;
}) {
  const visible = jobs.filter(j => !departmentId || j.departmentId === departmentId);
  return <OfficeDialog title="Recent assignments" onClose={onClose}>
    <div className="office-form-body office-history">
      {!visible.length && <small>This team has no assignments yet.</small>}
      {visible.map(job => <details key={job.jobId}><summary>
        {channelName(company,job.departmentId)} · {job.status} · {new Date(job.startedAt).toLocaleString()}
      </summary>
        <p>{job.prompt}</p>
        {job.error && <p role="alert">{job.error}</p>}
        {job.members.map(m => <button key={m.agentId} className="office-text-btn" onClick={() => onOpen(job.runId,m.agentId)}>
          <ArrowUpRight size={14}/>{m.name} · {m.status}{m.resumed && " · Continued"}
        </button>)}
      </details>)}
    </div>
  </OfficeDialog>;
}

function Assistants({nodes,roots,open}: {nodes:ActivityBranch[];roots:Set<string>;open:(id:string)=>void}) {
  return <ul>{nodes.filter(b => !roots.has(b.item.id)).map(({item,children}) => <li key={item.id}>
    <button className="office-child" onClick={() => open(item.id)}>
      <AgentCharacter state={item.state} source={item.source} size={29}/>
      <span>{item.name}</span><small>{stateNames[item.state]}</small>
    </button>
    {!!children.length && <Assistants nodes={children} roots={roots} open={open}/>}
  </li>)}</ul>;
}

function officeTheme(name:string) {
  if (/\b(audio|sound|music|sonido|música|foley)\b/i.test(name)) return "audio";
  if (/\b(art|arte|artwork|design|graphics|visual|diseño|assets)\b/i.test(name)) return "gallery";
  return "studio";
}

const departmentKey = (department: Department) => department.id;

function Rooms({ departments, created, children }: {
  departments: Department[];
  created: boolean;
  children: (department: Department, enter: boolean, onEmpty?: () => void) => ReactNode;
}) {
  const [mounted, setMounted] = useState(created);
  const { visible, ids, dismiss } = useOfficePresence(departments, departmentKey);
  useEffect(() => setMounted(true), []);
  return visible.map(d => children(d, mounted, ids.has(d.id) ? undefined : () => dismiss(d.id)));
}

function Room({onEnter, enterOnMount, helpersReady, onEmpty, department:d, data, names, models, appearances, branches, roots, open, openAgentChat, show, onUsage, now, recentPosts, offline, showChannel, deliveries, pauseVisits}: {
  showChannel:(post:ThreadSummary)=>void;
  onEnter?:(id:string)=>void;
  appearances?: Record<string, string>;
  enterOnMount:boolean; helpersReady:boolean; onEmpty?:()=>void;
  department:Department; data:OfficeState; names:Map<string,string>; models:Map<string,string>; branches:Map<string,ActivityBranch>; roots:Set<string>;
  open:(id:string)=>void; show:(modal:Modal)=>void; now:number; recentPosts:Exchange[]; offline:boolean;
  openAgentChat:(item:ActivityItem)=>void;
  onUsage:(departmentId:string)=>void;
  deliveries?: ActivityDelivery[];
  pauseVisits?: boolean;
}) {
  const jobs = data.jobs.filter(j => j.departmentId === d.id);
  const recent = jobs[0];
  const running = recent?.status === "running";
  const sessions = new Map(data.sessions.filter(s => s.departmentId === d.id).map(s => [s.definitionId,s]));
  const members: SceneMember[] = d.members.map(({definitionId}) => {
    const session = sessions.get(definitionId);
    const branch = session && branches.get(session.agentId);
    const seat = recent?.members.find(m => m.definitionId === definitionId);
    const status = running && seat ? seat.status : session?.status;
    const signal = branch?.item.state;
    const current = signal === "waiting" || signal === "working" || signal === "queued";
    const finished = seat?.finishedAt && now - seat.finishedAt < deskPauseMs;
    const pose = officePose(status);
    const terminal = pose === "completed" || pose === "failed" || pose === "stopped";
    const state = offline && session ? "unknown" : current ? signal : terminal && !finished ? "idle"
      : pose === "working" && signal === "unknown" ? "unknown" : pose;
    const sent = (post:ThreadSummary) => post.from===d.id && post.definitionId===definitionId;
    const post = recentPosts.find(p => sent(p) || (p.to===d.id && p.recipientId===definitionId));
    const mail = data.pendingMail?.find(m => m.departmentId === d.id && m.definitionId === definitionId);
    const pending = mail && (data.recentPosts?.find(p => p.id === mail.postId) ?? data.threads.find(p => p.id === mail.postId));
    const outgoing = post && sent(post);
    const target = post?.recipientId && names.get(post.recipientId);
    const dialogue = post && (outgoing ? (target || channelName(data.company,post.to)) : post.author);
    return {definitionId,name:names.get(definitionId) ?? seat?.name ?? "Missing agent",state,lead:definitionId === d.leadId,
      conversationId:branch?.item.id,
      model:branch?.item.model || models.get(definitionId),
      goalActive:!offline && branch?.item.goalActive,
      voiceActive:!offline && branch?.item.voiceActive,
      visiting:outgoing && isVisit(post) && d.members.some(m => m.definitionId === post.recipientId) ? post.recipientId : undefined,
      signal:post && {
        key:post.token,
        kind:!post.recipientId ? "channel" : isVisit(post) ? (outgoing ? "talk" : "listen") : (outgoing ? "send" : "receive"),
        label:(outgoing ? "To " : "From ") + dialogue, open:() => showChannel(post)
      },
      mail:mail && {count:mail.count, open:pending ? () => showChannel(pending) : undefined},
      appearance:appearances?.[definitionId],selectable:!!session};
  });
  const children = [...sessions.values()].filter(s => names.has(s.definitionId) && members.some(m => m.definitionId === s.definitionId)).flatMap(s => {
    const node = branches.get(s.agentId);
    const nodes = node?.children.filter(c => !roots.has(c.item.id)) ?? [];
    return nodes.length ? [{parent:s.definitionId,nodes}] : [];
  });
  const contact = recentPosts.find(p => !p.recipientId && (p.from===d.id || p.to===d.id));
  const team = () => show({kind:"channels",from:d.id,to:d.id});
  const lead = names.get(d.leadId);
  const addHelpers = (parent:string, nodes:ActivityBranch[]) => {
    for (const { item, children } of nodes) {
      if (roots.has(item.id)) continue;
      if (!item.voiceActive && !children.some(child => child.active) && !["working","queued","waiting"].includes(item.state) && now - item.updatedAt > 600_000) continue;
      const resting = ["completed","failed","stopped"].includes(item.state) && now - item.updatedAt > deskPauseMs;
      members.push({definitionId:"subagent/" + conversationKey(item), name:item.name, model:item.model, state:offline ? "unknown" : resting ? "idle" : item.state,
        conversationId:item.id,
        goalActive:!offline && item.goalActive,
        voiceActive:!offline && item.voiceActive,
        session:{source:item.source,project:item.project,parent}, appearance:item.definitionId ? appearances?.[item.definitionId] : undefined,
        helper:{parent,open:() => openAgentChat(item)}});
      addHelpers(item.name,children);
    }
  };
  for (const { parent, nodes } of children) addHelpers(names.get(parent) ?? parent, nodes);
  const visitors = new Map<string,ActivityItem>();
  for (const { item, children, active } of branches.values()) {
    if (item.location?.companyId !== data.company.id || item.location.departmentId !== d.id) continue;
    const age = now - item.updatedAt;
    if (!active && !item.voiceActive && age > 10 * 60_000) continue;
    const key = "guest/" + (item.agentId ?? item.id);
    visitors.set(key,item);
    members.push({definitionId:key, conversationId:item.id, name:item.name, model:item.model, state:offline ? "unknown" :
      !active && age > deskPauseMs ? "idle" : item.state, goalActive:!offline && item.goalActive,
      voiceActive:!offline && item.voiceActive, session:{source:item.source,project:item.project}});
    addHelpers(item.name,children);
  }
  const signal = departmentSignal(members.map(m => m.state), recent?.status, offline);
  if (onEnter) return <DepartmentWindow id={d.id} name={d.name} signal={signal} onEnter={onEnter}/>;
  return <article className="office-room" inert={!!onEmpty} data-department={d.id} aria-label={d.name}>
    <MenuButton className="office-sign" label={"Department · "+d.name} trigger={<>
      <strong>{d.name}</strong>
      <span data-job={recent?.status} data-active={signal.working > 0} data-waiting={signal.waiting} title={signal.caption}>
        <i/>{signal.waiting ? "Waiting" : signal.caption}
      </span>
      <ChevronDown size={16}/>
    </>}>
      <strong>{d.name}</strong>
      {d.goal && <p>{d.goal}</p>}
      <p><Crown size={14}/>{lead ?? "Missing agent"} · {d.members.length} {d.members.length===1?"member":"members"}</p>
      {running ? <button className="danger" onClick={() => show({kind:"stop",jobId:recent.jobId})}><CircleStop size={16}/>Stop assignment</button>
        : <button disabled={offline} onClick={() => show({kind:"assign",departmentId:d.id})}><SendHorizontal size={16}/>Assign goal</button>}
      <button onClick={team}><MessagesSquare size={16}/>Team channel</button>
      <button onClick={() => onUsage(d.id)}><ChartNoAxesColumn size={16}/>Limits &amp; usage</button>
      <button onClick={() => show({kind:"history",departmentId:d.id})}><History size={16}/>Assignment history</button>
      <button onClick={() => show({kind:"edit",title:"Edit team",draft:data.company,startAt:data.company.departments.indexOf(d)})}><Pencil size={16}/>Edit department</button>
      {!!children.length && <div className="office-assistants">{children.map(({parent,nodes}) => <div key={parent}>
        <strong><Users size={14}/>{names.get(parent)} · Subagents</strong>
        <Assistants nodes={nodes} roots={roots} open={open}/>
      </div>)}</div>}
    </MenuButton>
    <OfficeScene enterOnMount={enterOnMount} helpersReady={helpersReady} onEmpty={onEmpty} members={onEmpty ? [] : members}
      deliveries={deliveries} pauseVisits={offline || pauseVisits} calling={!!contact} theme={officeTheme(d.name)}
      routerLabel={"Open " + d.name + " channel"} onRouter={team}
      onNewChat={() => show({kind:"newChat", department:d})}
      onSelect={id => {
        const guest = visitors.get(id);
        if (guest) { openAgentChat(guest); return; }
        const session = sessions.get(id);
        if (!session) return;
        const item = branches.get(session.agentId)?.item;
        const member = members.find(member => member.definitionId === id);
        openAgentChat(item ?? {
          id:"control:" + session.agentId, agentId:session.agentId, runId:session.runId, definitionId:id,
          name:member?.name ?? "Agent", model:member?.model, project:home(data.company.repo), source:"control",
          state:member?.state && member.state !== "idle" ? member.state : "unknown", updatedAt:now,
        });
      }}/>
    {recent?.error && <p role="alert">{recent.error}</p>}
  </article>;
}

export function OfficeShell({onOpenConversation,navigation,browser}:{
  onOpenConversation:()=>void; navigation:ReactNode; browser?:BrowserOfficeControl;
}) {
  const {setConnection,registerRefresh,selectRun,setSelectedAgentId,projectDir} = useConsoleSelection();
  const cache = useQueryClient();
  const [createdCompany,setCreatedCompany] = useState<string>();
  const [selectedProject, setProject] = useState<OfficeProject>();
  const [selectedDepartment, setDepartment] = useState<string>();
  const [selected,setSelected] = useState(() => localStorage.getItem(selectedKey));
  const [modal,show] = useState<Modal>();
  const [usageSelection,setUsageSelection] = useState<OfficeUsageSelection>();
  const [connections,setConnections] = useState(false);
  const [chat,open] = useState<string>();
  const [started, setStarted] = useState<ChatReceipt>();
  useEffect(() => {
    if (!started) return;
    const timer = setTimeout(() => setStarted(undefined), 12_000);
    return () => clearTimeout(timer);
  }, [started]);
  const [replay,setReplay] = useState<{post:ThreadSummary;until:number}>();
  const floor = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLElement>(null);
  const [dialogRevision, setDialogRevision] = useState<string>();
  const preparedIntent = useRef<string>(undefined);
  const directory = useQuery({queryKey:directoryKey,queryFn:() => office<{companies:Company[];directory:string}>(""),refetchInterval:10000});
  const catalog = useQuery({queryKey:["office","agents"],queryFn:fetchAgentDefinitions,refetchInterval:20000});
  const companies = directory.data?.companies ?? [];
  const id = companies.find(c => c.id === selected)?.id;
  const common = !id && !!directory.data;
  const state = useQuery({queryKey:["office","state",id],queryFn:() => office<OfficeState>("/state?id="+id),
    enabled:!!id,refetchInterval:2000,retry:false,refetchOnWindowFocus:"always"});
  const data = state.data;
  const company = data?.company;
  const appearances = useAgentAppearances().data;
  const activity = useActivitySnapshot(false, common || !!data);
  const [officeOpenedAt] = useState(Date.now);
  const freshDeliveries = useMemo(() => activity.data?.deliveries?.filter(delivery => delivery.observedAt >= officeOpenedAt),
    [activity.data?.deliveries, officeOpenedAt]);
  const shared = useMemo(() => common && activity.data ? commonOffice(activity.data.items, activity.data.observedAt) : undefined,
    [common, activity.data]);
  const project = shared?.projects.find(p => p.id === selectedProject?.id) ?? selectedProject;
  const focusOffice = useCallback((out: boolean, target?: string) => {
    if (common) setProject(out ? undefined : shared?.projects.find(p => projectWindow(p) === target));
    else setDepartment(out ? undefined : target);
  }, [common, shared]);
  const {stage, outside, zoom, showOutside} = useOfficeZoom(common ? commonCompanyId : company?.id,
    company?.departments.length ?? 1, !!modal || !!chat || !!usageSelection, focusOffice);
  const visibleDepartment = !outside && (company?.departments.find(room => room.id === selectedDepartment)
    ?? (company?.departments.length === 1 ? company.departments[0] : undefined));
  const usageScope: OfficeUsageSelection = {
    client: "codex",
    companyId: company?.id ?? (common && !outside ? "unassigned" : undefined),
    departmentId: visibleDepartment ? visibleDepartment.id : undefined,
    projectId: !outside && project ? project.id || "no-project" : undefined,
    projectName: !outside ? project?.name : undefined,
  };
  const usageLabel = visibleDepartment ? visibleDepartment.name : company?.name ?? (!outside ? project?.name ?? "General" : "All sessions");
  useEffect(() => {
    if (outside) { setConnections(false); setReplay(undefined); setCreatedCompany(undefined); }
  }, [outside]);
  const expanded = modal?.kind === "directory" && modal.all;
  const history = useActivitySnapshot(true, expanded);
  const { branches, companySessions } = useMemo(() => {
    const index = new Map<string,ActivityBranch>();
    const companySessions: ActivityItem[] = [];
    if (common || !id) return { branches:index, companySessions };
    const assigned = new Set([
      ...(data?.sessions ?? []).map(session => session.agentId),
      ...(data?.jobs ?? []).flatMap(job => job.members.map(member => member.agentId)),
    ]);
    function visit(node:ActivityBranch, inherited = false) {
      // Keep the hierarchy during a feed outage without replaying stale work.
      if (activity.isError) node.item = {...node.item, state:"unknown"};
      if (node.item.agentId || node.item.location) index.set(node.item.agentId ?? node.item.id,node);
      const { item } = node;
      const belongs = item.location ? item.location.companyId === id : inherited || !!item.agentId && assigned.has(item.agentId);
      if (belongs) companySessions.push(item);
      node.children.forEach(child => visit(child, belongs));
    }
    activityTree(activity.data?.items ?? [],null,"").forEach(node => visit(node));
    return { branches:index, companySessions };
  },[activity.data, activity.isError, common, data?.sessions, data?.jobs, id]);
  const generalSessions = useMemo(() => shared?.sessions.filter(item => !project || activityProjectId(item) === project.id) ?? [],
    [shared, project]);
  const roots = new Set((data?.sessions ?? []).flatMap(s => branches.get(s.agentId)?.item.id ?? []));
  const arrival = started && activity.data?.items.find(i => i.id === started.id || (started.agentId && i.agentId === started.agentId));
  const focused = activity.data?.items.find(i => i.id === chat || conversationKey(i) === chat) ??
    (expanded ? history.data?.items.find(i => i.id === chat) : undefined);
  const names = new Map(catalog.data?.agents.map(a => [a.definition_id,a.name]));
  const models = new Map(catalog.data?.agents.map(a => [a.definition_id,a.model]));
  const now = Math.max(state.dataUpdatedAt, state.errorUpdatedAt) || Date.now();
  const replaying = replay && replay.post.companyId===id && now<replay.until ? replay.post : undefined;
  const recent = useExchanges(outside ? undefined : id, data?.recentPosts ?? data?.threads, replay);
  const offline = directory.isError || (common ? activity.isError : state.isError || catalog.isError);
  const close = () => show(undefined);
  const openAgentChat = (item: ActivityItem) => show({kind:"agentChat",item});
  const showChannel = (post:ThreadSummary) => show({kind:"channels",from:post.from,to:post.to,
    definitionId:post.definitionId,recipientId:post.recipientId});
  const play = (post:ThreadSummary) => {
    close();
    setReplay({post,until:Date.now()+10000});
    if (outside) { zoom(false, post.from); return; }
    const node = floor.current?.querySelector('[data-department="' + CSS.escape(post.from) + '"]');
    node?.scrollIntoView({block:"nearest"});
  };
  const choose = (key:string, created = false) => {
    setProject(undefined);
    setDepartment(undefined);
    if (key === commonCompanyId && common && outside) zoom(false);
    setCreatedCompany(created ? key : undefined);
    localStorage.setItem(selectedKey,key);
    setSelected(key); setStarted(undefined); setConnections(false); close(); open(undefined);setReplay(undefined);
  };
  const refresh = () => {void state.refetch();};
  const stop = useMutation({mutationFn:(jobId:string) => office("/stop",{id,jobId}),onSuccess:() => {refresh();close();}});
  const onRun = (runId:string,agentId:string) => {
    selectRun(runId);setSelectedAgentId(agentId);onOpenConversation();
  };
  const create = () => show({kind:"edit",title:"New company",startAt:0,
    draft:{name:"",goal:"",repo:projectDir || directory.data?.directory || "",departments:[newDepartment()]}});
  const saved = (company:Company) => {
    cache.setQueryData(directoryKey,{directory:directory.data?.directory,companies:companies.some(c => c.id === company.id)
      ? companies.map(c => c.id===company.id ? company : c) : [...companies,company]});
    choose(company.id, !companies.some(c => c.id === company.id));
    void cache.invalidateQueries({queryKey:["office"]});
  };
  const resumeRegistration = browser?.resume;
  useEffect(() => {
    if (!resumeRegistration) return;
    resumeRegistration.current = () => {
      const dialog = shell.current?.querySelector<HTMLDialogElement>("dialog[data-office-conversations][open]");
      return {
        projectId: project?.id,
        scrollTop: shell.current?.scrollTop ?? 0,
        conversation: dialog ? {
          conversationId: dialog.dataset.conversationId,
          channel: dialog.dataset.channel ? JSON.parse(dialog.dataset.channel) as Channel : undefined
        } : undefined
      };
    };
    return () => { resumeRegistration.current = undefined; };
  }, [project?.id, resumeRegistration]);

  // Apply the normal Office selection first, then acknowledge its rendered
  // destination. A change of company may need a fresh state/activity fetch.
  useEffect(() => {
    const intent = browser?.intent;
    if (!intent) return;
    if (intent.expiresAt <= Date.now()) {
      browser.finish(intent.id, "The office view did not become ready in time.");
      return;
    }
    const target = intent.target;
    const workspaceId = target?.companyId;
    if (directory.isError) {
      browser.finish(intent.id, "The office data could not be loaded.");
      return;
    }
    if (!directory.data) return;
    if (workspaceId && workspaceId !== commonCompanyId && !companies.some(c => c.id === workspaceId)) {
      browser.finish(intent.id, "That company is no longer available.");
      return;
    }
    if (workspaceId && workspaceId !== (id ?? commonCompanyId)) {
      if (workspaceId !== selected) choose(workspaceId);
      return;
    }
    if (state.isError || activity.isError || (!common && catalog.isError)) {
      browser.finish(intent.id, "The selected office could not be loaded.");
      return;
    }
    if (common ? !shared : !company || !data || !catalog.data) return;
    const conversationId = target?.view === "agent_chat" ? target.conversationId : intent.resume?.conversation?.conversationId;
    if (conversationId && !activity.data) return;
    const item = conversationId && activity.data?.items.find(i => conversationKey(i) === conversationId);
    if (conversationId && !item) {
      browser.finish(intent.id, "That conversation is no longer in the office activity feed.");
      return;
    }
    const departmentId = target?.view === "department" ? target.departmentId : undefined;
    if (departmentId && !company?.departments.some(d => d.id === departmentId)) {
      browser.finish(intent.id, "That department is no longer available.");
      return;
    }
    const restoreChat = intent.resume?.conversation;
    const channel = restoreChat?.channel ?? (target?.view === "company_chat" && company
      ? { from: company.departments[0].id, to: "*" } : undefined);
    const wantsDialog = Boolean(restoreChat || item || target?.view === "company_chat");
    if (preparedIntent.current !== intent.id) {
      preparedIntent.current = intent.id;
      if (intent.resume?.projectId) setProject(shared?.projects.find(p => p.id === intent.resume?.projectId));
      else if (workspaceId === commonCompanyId && (!item || (project && activityProjectId(item) !== project.id))) setProject(undefined);
      if (target?.view === "building" || departmentId) showOutside(!departmentId);
      if (target?.view === "building" || departmentId) setDepartment(departmentId);
      open(undefined);
      setUsageSelection(undefined);
      setDialogRevision(intent.id);
      show(item ? { kind:"agentChat", item } : channel ? { kind:"channels", ...channel }
        : wantsDialog ? { kind:"generalChats" } : undefined);
      return;
    }
    if (!shell.current || dialogRevision !== intent.id || (target?.view === "building" && !outside) || (departmentId && outside)) return;
    const node = shell.current;
    const dialog = node.querySelector<HTMLDialogElement>("dialog[data-office-conversations][open]");
    if (wantsDialog !== Boolean(dialog) || (item && dialog?.dataset.conversationId !== conversationId)) return;
    if (channel && !dialog?.dataset.channel) return;
    const room = departmentId && node.querySelector<HTMLElement>('[data-department="' + CSS.escape(departmentId) + '"]:not([inert])');
    if (departmentId && !room) return;
    if (room) {
      room.scrollIntoView({ block: room.offsetHeight + 68 > node.clientHeight ? "start" : "center", behavior: "instant" });
      room.querySelector<HTMLButtonElement>(".office-sign > button")?.focus({ preventScroll:true });
    } else if (target?.view === "building") node.scrollTop = 0;
    else if (intent.resume) node.scrollTop = intent.resume.scrollTop;
    const frame = requestAnimationFrame(() => browser.finish(intent.id));
    return () => cancelAnimationFrame(frame);
  });
  const busy = data?.jobs.filter(j => j.status==="running").map(j => j.departmentId) ?? [];
  useEffect(() => registerRefresh(() => {void cache.invalidateQueries({queryKey:["office"]});void cache.invalidateQueries({queryKey:["activity"]});}),[registerRefresh,cache]);
  useEffect(() => setConnection(offline ? "offline" : directory.data ? "live" : "connecting"),[offline,directory.data,setConnection]);
  const notice = replaying ?? recent.at(-1) ?? data?.threads[0];
  const switcher = <div className="office-switch">
    <button aria-pressed={common && project === undefined} onClick={() => choose(commonCompanyId)}>
      {common && project === undefined ? <Check size={16}/> : <Building2 size={16}/>}Company · All projects
    </button>
    {companies.map(c => <button key={c.id} title={c.repo} aria-pressed={c.id===id} onClick={() => choose(c.id)}>
      {c.id===id ? <Check size={16}/> : <Building2 size={16}/>}{c.name} · {home(c.repo)}
    </button>)}
  </div>;
  const showRoster = () => show({kind:"directory", all:false});
  const newChat = () => show({kind:"newChat"});
  const createChat = <button type="button" aria-label="New chat" title="New chat" onClick={newChat}>
    <SquarePen size={18}/><span>New chat</span>
  </button>;
  const usageButton = <button type="button" aria-label="Limits and usage" title="Limits and usage" onClick={() => setUsageSelection({companyId:company?.id})}>
    <ChartNoAxesColumn size={18}/><span>Usage</span>
  </button>;
  const zoomButton = <button type="button" className="office-zoom" onClick={() => zoom(!outside)}
    aria-label={outside ? "Zoom in to offices" : "Zoom out to building"}
    title={outside ? "Zoom in to offices (+)" : "Zoom out to building (−)"}
    aria-keyshortcuts={outside ? "Plus" : "Minus"}>
    {outside ? <ZoomIn size={19}/> : <ZoomOut size={19}/>}
    <span>{outside ? "Offices" : "Building"}</span>
  </button>;
  const usageSign = <OfficeUsageBillboard selection={usageScope} label={usageLabel}
    onDetails={() => setUsageSelection(usageScope)}/>;
  const room = (d: Department, enter = false, onEmpty?: () => void) => company && data && (
    <Room key={d.id} enterOnMount={enter} helpersReady={!!(catalog.data && activity.data) || !data.sessions.length}
      onEmpty={onEmpty} department={d} data={data} names={names} models={models} appearances={appearances} branches={branches} roots={roots} open={open}
      offline={offline} openAgentChat={openAgentChat} show={show} now={now} recentPosts={recent} showChannel={showChannel}
      onUsage={departmentId => setUsageSelection({companyId:company.id,departmentId})}
      deliveries={freshDeliveries} pauseVisits={!!modal || !!chat}
      onEnter={outside ? department => zoom(false, department) : undefined}/>
  );
  return <main ref={shell} className="office-shell" data-view={outside ? "building" : "offices"}>
    <City/>
    <header className="office-hud">
      <MenuButton label="Agent Control" trigger={<Menu size={21}/>} className="office-navigation">
        {navigation}
      </MenuButton>
      {company && data ? <>
        <MenuButton className="office-company" label={"Company and project · " + company.name} trigger={<>
          <Building2 size={19}/><strong>{company.name}</strong>
          <span title={company.repo}>{home(company.repo)}</span><ChevronDown size={15}/>
        </>}>
          <strong>{company.name}</strong>
          {company.goal && <p>{company.goal}</p>}
          <p><Folder size={14}/>{company.repo}</p>
          {switcher}
          <button onClick={() => show({kind:"edit",draft:company,title:"Edit company",startAt:0})}><Pencil size={16}/>Edit company</button>
          <button onClick={() => show({kind:"edit",title:"Add department",startAt:company.departments.length,
            draft:{...company,departments:[...company.departments,newDepartment()]}})}><Plus size={16}/>Add department</button>
          <button onClick={() => show({kind:"edit",draft:copyCompany(company),title:"Duplicate into another project",startAt:0})}><CopyPlus size={16}/>Duplicate</button>
          <button onClick={create}><Plus size={16}/>New company</button>
          <button onClick={() => show({kind:"history"})}><History size={16}/>Assignment history</button>
          <button aria-pressed={connections} onClick={() => { if (outside) zoom(false); setConnections(!connections); }}><Network size={16}/>{connections?"Hide":"Show"} connections</button>
        </MenuButton>
        <div className="office-hud-tools">
          {zoomButton}
          {usageButton}
          {createChat}
          {(connections || replaying) && <button className="office-optout" aria-label="Hide connections" onClick={() => {setConnections(false);setReplay(undefined);}}>
            <Network size={16}/><span>{replaying ? "Replay" : "Connections"}</span><X size={14}/>
          </button>}
          <button aria-label="Channels" title="Channels" onClick={() => show({kind:"channels",from:company.departments[0].id,to:"*"})}>
            <MessagesSquare size={18}/><span>Channels</span>
          </button>
          <button className="office-go" aria-label="Assign work" title={busy.length === company.departments.length ? "All departments are busy" : "Assign work"}
            disabled={offline || busy.length === company.departments.length} onClick={() => show({kind:"assign"})}>
            <SendHorizontal size={16}/><span>Assign work</span>
          </button>
        </div>
      </> : <>
        <MenuButton className="office-company" label="Company and project · Company" trigger={<>
          <Building2 size={19}/><strong>Company</strong><span>{project?.name ?? "All projects"}</span><ChevronDown size={15}/>
        </>}>
          <p>Sessions outside your project companies appear here automatically.</p>
          {switcher}
          {!!shared?.projects.length && <>
            <strong>On the floor</strong>
            <div className="office-switch">{shared.projects.map(p =>
              <button key={p.id} onClick={() => outside ? zoom(false, projectWindow(p)) : setProject(p)}>
                {project?.id === p.id ? <Check size={16}/> : <Folder size={16}/>}{p.name}
              </button>)}</div>
          </>}
          <button onClick={showRoster} disabled={!activity.data}><History size={16}/>Sessions and history</button>
          <button disabled={!catalog.data} onClick={create}><Plus size={16}/>New company</button>
        </MenuButton>
        {common && <div className="office-hud-tools">
          {project !== undefined && <button className="office-optout" title="All projects" aria-label="All projects" onClick={() => setProject(undefined)}>
            <X size={16}/><span>All projects</span>
          </button>}
          {zoomButton}
          {usageButton}
          <button type="button" aria-label="Sessions and history" title="Sessions and history" onClick={showRoster} disabled={!activity.data}>
            <History size={18}/><span>Sessions</span>
          </button>
          {createChat}
          <button type="button" aria-label="Create a company" title="Create a company" onClick={create} disabled={!catalog.data}>
            <Plus size={18}/><span>New company</span>
          </button>
        </div>}
      </>}
    </header>
    <div className="office-content" ref={stage}>
      {offline && <div role="alert">{directory.error?.message ?? (common ? activity.error?.message : state.error?.message ?? catalog.error?.message) ?? "Office offline"}</div>}
      {!offline && (!directory.data || (common ? !activity.data : !catalog.data || !company)) && <p role="status">Opening offices…</p>}
      {common && shared && activity.data && <>
        <CommonOffice floor={shared} signals={activity.data.sources} project={project} offline={offline} appearances={appearances} outside={outside}
          usageSign={usageSign}
          deliveries={freshDeliveries} pauseVisits={!!modal || !!chat}
          enter={target => zoom(false, target)} showRoster={showRoster} open={key => {
            const item = generalSessions.find(session => conversationKey(session) === key);
            if (item) openAgentChat(item);
          }} onNewChat={newChat} onRouter={() => show({kind:"generalChats"})}/>
        {modal?.kind==="directory" && <CommonRoster project={project} snapshot={expanded && history.data ? history.data : activity.data}
          all={expanded && !!history.data} pending={expanded && history.isPending} error={expanded && history.isError}
          onAll={() => expanded ? void history.refetch() : show({kind:"directory",all:true})} open={open} onClose={close}/>}
      </>}
      {company && data && <>
        <div className="office-building" key={company.id}>
          {outside ? <Facade name={company.name} count={company.departments.length} sign={usageSign}>
            {company.departments.map(d => room(d))}
          </Facade> :
            <OfficeFloor sign={usageSign} floor={floor}>
              <Rooms departments={company.departments} created={createdCompany === company.id}>{room}</Rooms>
              <PaperFlights exchanges={recent} floor={floor}/>
              {connections && <OfficeLines floor={floor} threads={data.threads} recent={recent}
                label={post=>channelLabel({company,names},post)} onOpen={showChannel}/>}
            </OfficeFloor>}
          <div className="office-radio">
            {outside && !offline ? <LightKey/> : <span data-online={!offline}>
              <i/>{offline ? "Offline" : busy.length ? busy.length + (busy.length === 1 ? " assignment" : " assignments") : "Connected"}
            </span>}
            {notice && <button onClick={() => showChannel(notice)} data-live={recent.some(p => p.id === notice.id)} title="Open conversation">
              {notice.recipientId ? <MessageCircle size={14}/> : <Radio size={16}/>}
              {replaying && <b>Replay</b>}
              <strong>{notice.agentId ? notice.author : "You"}</strong>
              <ArrowRight size={14}/>
              <strong>{notice.recipientId ? names.get(notice.recipientId) ?? "Former member" : channelName(company,notice.to)}</strong>
              <small>{elapsed(notice.createdAt,now)}</small>
            </button>}
          </div>
        </div>
        {modal?.kind==="assign" && catalog.data && <AssignDialog company={company} catalog={catalog.data} departmentId={modal.departmentId} busy={busy} onChange={refresh} onClose={close}/>}
        {modal?.kind==="history" && <TeamHistory company={company} jobs={data.jobs} departmentId={modal.departmentId} onOpen={onRun} onClose={close}/>}
        {modal?.kind==="stop" && <OfficeDialog title="Stop this assignment?" onClose={close}>
          <div className="office-form-body">Active members will be interrupted and later stages will be skipped.
            {stop.error && <p role="alert">{stop.error.message}</p>}
            <button type="button" className="office-btn danger" disabled={stop.isPending} onClick={() => stop.mutate(modal.jobId)}>Stop assignment</button>
          </div>
        </OfficeDialog>}
      </>}
      {(modal?.kind === "agentChat" || modal?.kind === "generalChats" || modal?.kind === "channels") &&
        <OfficeConversations key={dialogRevision} workspace={company?.name ?? project?.name ?? "General"}
          initialItem={modal.kind === "agentChat" ? modal.item : undefined}
          initialChannel={modal.kind === "channels" ? modal : undefined}
          items={company ? companySessions : generalSessions}
          onUsage={item => setUsageSelection({companyId:company?.id,threadId:item.id,threadName:item.name})}
          companyChannels={company && data ? {company,names,threads:data.threads,onSent:refresh,onReplay:play} : undefined}
          onClose={close} onOpen={item => {
            if (company && item.runId && item.agentId && (!item.hasTranscript || item.state === "waiting")) {
              onRun(item.runId, item.agentId);
            } else {
              open(conversationKey(item));
            }
          }}/>}
      {modal?.kind === "newChat" && <NewChat close={close} projectId={project?.id} initialProject={company?.repo ?? (!project ? projectDir || undefined : undefined)}
        room={company && modal.department ? { companyId:company.id, departmentId:modal.department.id, name:modal.department.name } : undefined}
        onStarted={receipt => {
          close();
          if (company && !modal.department) choose(commonCompanyId);
          else if (common && project && receipt.projectId !== project.id) setProject(undefined);
          if (outside) zoom(false);
          setStarted(receipt);
        }}/>}
      {started && !modal && !chat && <aside className="office-arrival" role="status">
        <button type="button" disabled={!arrival} onClick={() => { if (arrival) open(conversationKey(arrival)); setStarted(undefined); }}>
          <SquarePen size={15}/>{arrival ? "Open chat · " + arrival.name : "Starting conversation…"}
        </button>
        <button type="button" aria-label="Dismiss" onClick={() => setStarted(undefined)}><X size={14}/></button>
      </aside>}
      {focused && <ActivityDetail key={focused.agentId ?? focused.id} item={focused} onClose={() => open(undefined)}
        onRun={focused.runId && focused.agentId ? () => onRun(focused.runId!,focused.agentId!) : undefined}/>}
      {modal?.kind==="edit" && catalog.data && <CompanyEditor initial={modal.draft} title={modal.title} startAt={modal.startAt} catalog={catalog.data} onSaved={saved} onClose={close}/>}
      {usageSelection && <OfficeUsage selection={usageSelection} sessions={activity.data?.items} onClose={() => setUsageSelection(undefined)}/>}
    </div>
  </main>;
}
