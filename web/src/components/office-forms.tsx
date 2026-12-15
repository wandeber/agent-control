"use client";

import { Check, Crown, Plus, Trash2, UserPlus, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { configureAgentDefinition, fetchAgentDefinitionInventory } from "@/lib/api";
import { createAgentDraft, suggestedAgentName, type AgentCatalogResult } from "@/lib/agent-definitions";
import { newDepartment, office, projectFolderExample, type Company, type CompanyDraft, type Department } from "@/lib/office";
import { AgentCharacter, CharacterPicker, useAgentAppearances } from "./agent-character";

export function OfficeDialog({title, onClose, className = "", children}: {title:string; onClose:()=>void; className?:string; children:ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={"office-dialog " + className} aria-label={title} onCancel={onClose}>
    <header><h2>{title}</h2><button type="button" className="office-icon" aria-label="Close" onClick={onClose}><X size={18}/></button></header>
    {children}
  </dialog>;
}

function CreateMember({catalog, repo, onCreate, close}: {
  catalog:AgentCatalogResult; repo:string; onCreate:(id:string)=>void; close:()=>void;
}) {
  const suggested = suggestedAgentName(catalog.agents);
  const [name,setName] = useState("");
  const [instructions,setInstructions] = useState("");
  const [template,setTemplate] = useState(catalog.agents[0]?.definition_id ?? "");
  const cache = useQueryClient();
  const create = useMutation({
    mutationFn:async () => {
      const patch = { name:name.trim() || suggested, description:instructions.trim().slice(0,200), instructions:instructions.trim() };
      return configureAgentDefinition(template
        ? {operation:"duplicate",source_id:template,expected_revision:catalog.revision,patch}
        : {operation:"create",expected_revision:catalog.revision,
            patch:{...createAgentDraft(await fetchAgentDefinitionInventory(repo),catalog.agents),...patch}});
    },
    onSuccess:result => {
      cache.setQueryData(["office","agents"],{...catalog,revision:result.revision,agents:result.agents});
      onCreate(result.definition.definition_id);
    }
  });
  return <div className="office-new-member">
    <strong>New reusable agent</strong>
    <div className="office-pair">
      <label>Name<input value={name} onChange={e => setName(e.target.value)} placeholder={suggested}/></label>
      <label>Inherit model & tools<select value={template} onChange={e => setTemplate(e.target.value)}>
        {catalog.agents.map(a => <option key={a.definition_id} value={a.definition_id}>{a.name} · {a.harness ?? "pi"} · {a.model}</option>)}
        <option value="">Harness defaults</option>
      </select></label>
    </div>
    <label>Instructions<textarea value={instructions} placeholder="Design footsteps and ambient sound loops…" onChange={e => setInstructions(e.target.value)}/></label>
    <small>Saved to Settings → Agents immediately. Customize its capabilities there.</small>
    {create.error && <p role="alert">{create.error.message}</p>}
    <div className="office-actions"><button type="button" className="office-btn primary" disabled={!instructions.trim() || create.isPending} onClick={() => create.mutate()}>Create & add</button>
      <button type="button" className="office-btn" disabled={create.isPending} onClick={close}>Cancel</button></div>
  </div>;
}

function TeamForm({department:d,catalog,repo,onChange}: {
  department:Department; catalog:AgentCatalogResult; repo:string; onChange:(d:Department)=>void;
}) {
  const [creating, setCreating] = useState(false);
  const [picker, setPicker] = useState("");
  const appearances = useAgentAppearances().data;
  const add = (id:string) => {
    onChange({...d,leadId:d.leadId || id,members:[...d.members,{definitionId:id,brief:"",stage:1}]});
    setCreating(false);
  };
  return <div className="office-team-form">
    <div className="office-pair">
      <label>Department<input value={d.name} placeholder="Art" maxLength={80} required onChange={e => onChange({...d,name:e.target.value})}/></label>
      <label>Department goal<input value={d.goal} maxLength={4000} placeholder="Build the visual world" onChange={e => onChange({...d,goal:e.target.value})}/></label>
    </div>
    <div className="office-add">
      <select aria-label="Add existing agent" value="" disabled={d.members.length>=16} onChange={e => add(e.target.value)}>
        <option value="" disabled>Add an existing agent…</option>
        {catalog.agents.filter(a => !d.members.some(m => m.definitionId === a.definition_id)).map(a =>
          <option key={a.definition_id} value={a.definition_id}>{a.name} · {a.harness ?? "pi"} · {a.model}</option>)}
      </select>
      <button type="button" className="office-btn" disabled={creating || d.members.length>=16} onClick={() => setCreating(true)}><UserPlus size={15}/>New agent</button>
    </div>
    {creating && <CreateMember catalog={catalog} repo={repo} onCreate={add} close={() => setCreating(false)}/>}
    {d.members.map(m => {
      const agent = catalog.agents.find(a => a.definition_id === m.definitionId);
      const lead = m.definitionId === d.leadId;
      const change = (patch:Partial<typeof m>) => onChange({...d,members:d.members.map(item => item === m ? {...item,...patch} : item)});
      return <div key={m.definitionId} className="office-member">
        <div className="office-row">
          <button type="button" className="office-avatar" title="Change character for this definition" aria-label={"Character for " + agent?.name} onClick={() => setPicker(picker === m.definitionId ? "" : m.definitionId)}>
            <AgentCharacter appearance={appearances?.[m.definitionId]} state="working" size={40}/>
          </button>
          <div className="office-agent-title"><strong>{agent?.name ?? "Missing definition"}</strong><small>{agent?.harness ?? "pi"} · {agent?.model} · {agent?.reasoning_effort}</small></div>
          <button type="button" className="office-btn" aria-pressed={lead} onClick={() => onChange({...d,leadId:m.definitionId})}><Crown size={14}/>{lead ? "Lead" : "Make lead"}</button>
          <button type="button" className="office-icon" aria-label={"Remove " + agent?.name} onClick={() => {
            const members = d.members.filter(item => item !== m);
            onChange({...d,members,leadId: lead ? members[0]?.definitionId ?? "" : d.leadId});
          }}><X size={16}/></button>
        </div>
        {picker === m.definitionId && <CharacterPicker definitionId={m.definitionId}/>}
        <div className="office-add">
          <input value={m.brief} aria-label={"Role for " + agent?.name} maxLength={4000} onChange={e => change({brief:e.target.value})} placeholder="Responsibility in this team"/>
          <label className="office-stage">Stage<select value={m.stage} onChange={e => change({stage:Number(e.target.value)})}>{Array.from({length:16},(_,i) => <option key={i}>{i+1}</option>)}</select></label>
        </div>
      </div>;
    })}
    <small>The lead decides who works in automatic mode. In manual mode, members at the same stage start together. Later stages receive their results.</small>
  </div>;
}

export function CompanyEditor({initial,title,catalog,startAt,onClose,onSaved}: {
  initial:CompanyDraft; title:string; catalog:AgentCatalogResult; startAt:number; onClose:()=>void; onSaved:(c:Company)=>void;
}) {
  const [draft,setDraft] = useState(initial);
  const [current,setCurrent] = useState(startAt);
  const dept = draft.departments[current];
  const save = useMutation({mutationFn:() => office<Company>("/save",draft),onSuccess:onSaved});
  const valid = draft.departments.every(d => d.name.trim() && d.members.length);
  return <OfficeDialog title={title} onClose={onClose}>
    <form onSubmit={e => {e.preventDefault(); if (valid && !save.isPending) save.mutate();}}>
      <div className="office-form-body">
        <div className="office-pair"><label>Company name<input value={draft.name} required maxLength={80} placeholder="Pixel Works" onChange={e => setDraft({...draft,name:e.target.value})}/></label>
          <label>Project folder<input value={draft.repo} disabled={!!draft.id} required placeholder={projectFolderExample()} onChange={e => setDraft({...draft,repo:e.target.value})}/></label></div>
        <label>Company goal<input value={draft.goal} maxLength={4000} placeholder="Create a playable prototype" onChange={e => setDraft({...draft,goal:e.target.value})}/></label>
        <div className="office-tabs">
          {draft.departments.map((d,i) => <button type="button" key={d.id} aria-pressed={current === i} onClick={() => setCurrent(i)}>{d.name || "New department"} · {d.members.length}</button>)}
          <button type="button" disabled={draft.departments.length>=24} onClick={() => {setCurrent(draft.departments.length);setDraft({...draft,departments:[...draft.departments,newDepartment()]});}}>
            <Plus size={14}/>Department
          </button>
        </div>
        <TeamForm key={dept.id} department={dept} repo={draft.repo} catalog={catalog} onChange={d => setDraft({...draft,departments:draft.departments.map(item => item === dept ? d : item)})}/>
        {draft.departments.length>1 && <button className="office-text-btn" type="button" onClick={() => {
          setDraft({...draft,departments:draft.departments.filter(item => item !== dept)}); setCurrent(0);
        }}><Trash2 size={13}/>Remove department from layout</button>}
      </div>
      <footer>
        {save.error ? <p role="alert">{save.error.message}</p> : !valid && <small>Name each department and add at least one member.</small>}
        <button type="submit" className="office-btn primary" disabled={!valid || save.isPending}><Check size={16}/>{save.isPending ? "Saving…" : "Save company"}</button>
      </footer>
    </form>
  </OfficeDialog>;
}

export function AssignDialog({company,catalog,departmentId,busy,onChange,onClose}: {
  company:Company; catalog:AgentCatalogResult; departmentId?:string; busy:string[]; onChange:()=>void; onClose:()=>void;
}) {
  const available = company.departments.filter(d => !busy.includes(d.id));
  const [targets,setTargets] = useState(departmentId ? [departmentId] : available.map(d => d.id));
  const [prompt,setPrompt] = useState("");
  const [context,setContext] = useState("continue");
  const [sandbox,setSandbox] = useState("read_only");
  const [mode,setMode] = useState("auto");
  const [exceptions,setExceptions] = useState<string[]>([]);
  const selected = company.departments.filter(d => targets.includes(d.id));
  const [failed,setFailed] = useState<string[]>([]);
  const submit = useMutation({
    mutationFn:async () => Promise.allSettled(selected.map(d =>
      office("/launch",{id:company.id,revision:company.revision,departmentId:d.id,mode,context,prompt,sandbox,
        ...(mode === "team" ? { memberIds:d.members.filter(m => !exceptions.includes(d.id + m.definitionId)).map(m => m.definitionId) } : {})}))),
    onSuccess:results => {
      onChange();
      const errors = results.flatMap((r,i) => r.status === "rejected" ? [{department:selected[i],message:r.reason?.message}] : []);
      if (!errors.length) {onClose();return;}
      setTargets(errors.map(err => err.department.id));
      setFailed(errors.map(err => err.department.name + " · " + err.message));
    }
  });
  const toggle = (list:string[], id:string) => list.includes(id) ? list.filter(i => i !== id) : [...list,id];
  const empty = mode === "team" && selected.some(d => d.members.every(m => exceptions.includes(d.id + m.definitionId)));
  return <OfficeDialog title="Assign a goal" onClose={onClose}>
    <form onSubmit={e => {e.preventDefault(); if (!submit.isPending) submit.mutate();}}>
      <div className="office-form-body">
        <small>{company.name} · {company.repo}</small>
        <label>What should they achieve?<textarea required autoFocus maxLength={32000} value={prompt} onChange={e => setPrompt(e.target.value)}
          placeholder="Build a walk cycle and a matching set of footsteps. Share the timing between teams." rows={4}/></label>
        <div className="office-tabs">
          {company.departments.map(d => <button type="button" key={d.id} aria-pressed={targets.includes(d.id)} disabled={busy.includes(d.id)} onClick={() => setTargets(toggle(targets,d.id))}>
            {targets.includes(d.id) && <Check size={14}/>}{d.name}{busy.includes(d.id) && " · Busy"}
          </button>)}
        </div>
        <label>Coordination<select value={mode} onChange={e => setMode(e.target.value)}>
          <option value="auto">Let each lead decide who works</option>
          <option value="team">Choose members and use saved stages</option>
        </select></label>
        {selected.map(d => <div key={d.id} className="office-choices">
          <strong>{d.name}</strong>
          {d.members.map(m => {
            const agent = catalog.agents.find(a => a.definition_id === m.definitionId);
            const key = d.id + m.definitionId;
            const lead = d.leadId === m.definitionId;
            return <label key={key} className="office-row">
              {mode === "team" ? <input type="checkbox" checked={!exceptions.includes(key)} onChange={() => setExceptions(toggle(exceptions,key))}/> : lead ? <Crown size={15}/> : <span>↳</span>}
              {agent?.name ?? "Missing definition"} <small>{agent?.harness ?? "pi"} · {agent?.model} · {agent?.reasoning_effort}</small>
              <small>{mode === "team" ? "Stage " + m.stage : lead ? "Lead" : "As needed"}</small>
            </label>;
          })}
        </div>)}
        <div className="office-pair">
          <label>Context<select value={context} onChange={e => setContext(e.target.value)}><option value="continue">Continue existing sessions</option><option value="fresh">Start fresh sessions</option></select></label>
          <label>Project access<select value={sandbox} onChange={e => setSandbox(e.target.value)}><option value="read_only">Read only</option><option value="workspace">Workspace write</option></select></label>
        </div>
        <small>{context === "continue" ? "New members start a session. Changed definitions or access may require fresh context." : "Selected workers start new chats. Department channel history stays available."} {targets.length>1 ? "Departments start independently in parallel." : ""}</small>
        {failed.map(msg => <p role="alert" key={msg}>{msg}</p>)}
      </div>
      <footer><small>Uses the configured providers and their usage limits.</small>
        <button type="submit" className="office-btn primary" disabled={!targets.length || empty || !prompt.trim() || submit.isPending}>{submit.isPending ? "Starting…" : "Start work"}</button></footer>
    </form>
  </OfficeDialog>;
}
