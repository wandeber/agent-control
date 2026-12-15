"use client";

import { Cable, ChevronRight, Hash, LockKeyhole, Radio, Users } from "lucide-react";
import type { ReactNode } from "react";
import { channelCommands } from "../../../mcp/agent-control/src/office-protocol";
import type { ArtifactRecord } from "@/lib/types";
import { ChatMarkdown } from "./chat-markdown";

// Resolve numbers from this turn's directory. The live team may have been
// reordered or renamed since a message was sent.
function directRecipient(context: string, address: string) {
  const match = /^(.*)\/([1-9]\d*)$/.exec(address);
  if (!match) return address;
  const department = match[1].trim();
  const prefix = JSON.stringify(department) + " ";
  const directory = context.split("\n").find(row => row.startsWith(prefix));
  if (directory) {
    for (const [, number, name] of directory.slice(prefix.length).matchAll(/(?:^|, )(\d+) ("(?:[^"\\]|\\.)*")/g)) {
      if (number === match[2]) {
        try { return JSON.parse(name) + " · " + department; } catch { break; }
      }
    }
  }
  return address;
}

type Task = {member:number; stage:number; brief:string};

function delegation(line: string, context: string) {
  if (!line.startsWith("@delegate")) return;
  try {
    const tasks: Task[] = JSON.parse(line.slice("@delegate".length));
    if (!Array.isArray(tasks) || !tasks.length || tasks.length > 15 || !tasks.every(task =>
      Number.isInteger(task?.member) && Number.isInteger(task?.stage) && typeof task?.brief === "string")) return;
    const roster = JSON.parse(context.split("\n").find(row => row.startsWith("Roster: "))?.slice(8) ?? "[]");
    return tasks.map(task => {
      const name = roster.find((person: {member:number}) => person.member === task.member)?.name;
      return { ...task, name: typeof name === "string" ? name : "Member " + task.member };
    });
  } catch {
    // Incomplete streaming instructions remain visible as ordinary text.
    return;
  }
}

export function OfficeReply({ context, text, artifacts }: {
  context:string; text:string; artifacts:ReadonlyMap<string,ArtifactRecord>;
}) {
  const lines = text.trimEnd().split(/\r\n|\n|\r/);
  const last = lines.length - 1;
  const tasks = delegation(lines[last], context);
  const children: ReactNode[] = [];
  let start = 0;
  const prose = (end: number) => {
    const part = lines.slice(start, end).join("\n");
    if (part.trim()) children.push(<ChatMarkdown key={"part-" + start} text={part} artifacts={artifacts}/>);
  };
  for (const {index, scope, target, text: body} of channelCommands(lines)) {
    if (!body) continue;
    prose(index);
    const Icon = scope === "dm" ? LockKeyhole : scope === "company" ? Radio : scope === "team" ? Hash : Cable;
    const label = scope === "dm" ? "Direct · " + directRecipient(context, target)
      : scope === "team" ? "Department" : scope === "company" ? "Everyone" : "Shared · " + target;
    children.push(<div className="chat-office-post" data-private={scope === "dm"} key={index}>
      <strong title={lines[index]}><Icon size={13}/>{label}</strong>
      <span>{body}</span>
    </div>);
    start = index + 1;
  }
  prose(tasks ? last : lines.length);
  return <div className="chat-office-reply">
    {children}
    {tasks && <details className="chat-activity-row">
      <summary><ChevronRight size={14}/><Users size={14}/>Delegation request · {tasks.map(task => task.name).join(", ")}</summary>
      <div className="chat-activity-body">
        {tasks.map(({name,stage,brief},index) => <p key={index}><b>Stage {stage} · {name}</b><br/>{brief}</p>)}
        <pre>{lines[last]}</pre>
      </div>
    </details>}
  </div>;
}
