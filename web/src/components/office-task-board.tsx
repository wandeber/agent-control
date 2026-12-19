import { useState } from "react";
import type { ActivityTask } from "@/lib/activity";
import { MenuButton } from "./menu-button";
import type { SceneMember } from "./office-motion";
import styles from "./office-task-board.module.css";

const statusLabels: Record<ActivityTask["status"], string> = {
  pending: "Pending",
  inProgress: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
  unknown: "Unknown",
};

type TaskThread = { id: string; name: string; tasks: ActivityTask[] };

function TaskPanel({ threads }: { threads: TaskThread[] }) {
  const [selected, setSelected] = useState(threads[0].id);
  const thread = threads.find(item => item.id === selected);
  const completed = thread?.tasks.filter(task => task.status === "completed").length;
  return <section aria-label="Office task list">
    <h2>Tasks</h2>
    {threads.length > 1 || !thread ? <label className={styles.threadPicker}>
      <span className="sr-only">Conversation</span>
      <select value={selected} onChange={event => setSelected(event.target.value)}>
        {!thread && <option value={selected} disabled>Previous conversation</option>}
        {threads.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select>
    </label> : <strong className={styles.threadName}>{thread.name}</strong>}
    {thread ? <>
      <p className={styles.progress}>{completed} of {thread.tasks.length} completed</p>
      <ul className={styles.tasks} role="list" tabIndex={0} aria-label="Task statuses">
        {thread.tasks.map((task, index) => <li key={index} data-task-status={task.status}>
          <span>{task.text}</span>
          <small>{statusLabels[task.status]}</small>
        </li>)}
      </ul>
    </> : <p className={styles.progress}>There are no tasks available for this conversation.</p>}
  </section>;
}

export function OfficeTaskBoard({ members }: { members: SceneMember[] }) {
  const threads = new Map<string, TaskThread>();
  for (const { conversationId, name, tasks } of members) {
    if (conversationId && tasks?.length) threads.set(conversationId, { id: conversationId, name, tasks });
  }
  if (!threads.size) return null;
  return <MenuButton className={styles.board} panelClassName={styles.panel} label="Open office task board" trigger={
    <svg viewBox="0 0 74 42" aria-hidden="true" shapeRendering="crispEdges">
      <path fill="#352a38" d="M3 5h70v36H3z" />
      <path fill="#af7b57" d="M0 2h70v36H0z" />
      <path fill="#e1ae78" d="M0 2h70v2H0zm0 2h2v32H0z" />
      <path fill="#795141" d="M2 36h68v2H2zm66-32h2v32h-2z" />
      <path fill="#2a3e40" d="M4 6h62v28H4z" />
      <path fill="#3c5451" d="M4 6h62v2H4z" />
      <path fill="#c6dea1" d="M11 12h2v2h2v-3h2v5h-6zM11 19h2v2h2v-3h2v5h-6z" />
      <path fill="#cfd9bc" d="M11 26h6v6h-6zm1 1v4h4v-4z" fillRule="evenodd" />
      <path fill="#cfd9bc" d="M22 13h24v2H22zm0 7h30v2H22zm0 7h19v2H22z" />
      <path fill="#e5c688" d="M57 9h6v7h-6zm-4 23h10v2H53z" />
    </svg>
  }>
    <TaskPanel threads={[...threads.values()]} />
  </MenuButton>;
}
