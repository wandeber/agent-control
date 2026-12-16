"use client";

import { useQueryClient } from "@tanstack/react-query";
import { PanelRight } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { questionInboxQueryKey, useQuestionInbox } from "@/lib/api";
import type { UserQuestionRequest } from "@/lib/types";
import { QuestionInbox } from "./user-questions";
import type { InboxControl } from "./office-inbox-control";
import styles from "./office-attention.module.css";

export function OfficeAttention({ children, draggable, control }: { children: ReactNode; draggable: boolean; control?: InboxControl }) {
  const inbox = useQuestionInbox();
  const cache = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const lastFocused = useRef<HTMLElement>(null);
  const panelId = useId();
  const questions = inbox.data?.questions.filter(question => question.state === "pending") ?? [];
  const native = inbox.data?.native ?? [];
  const count = questions.length + native.length;

  // Return the space after the last reply, including a reply from another thread.
  useLayoutEffect(() => { if (!count) setExpanded(false); }, [count]);
  useLayoutEffect(() => {
    // A reply from any client can remove the focused card while it is open.
    if (lastFocused.current?.isConnected !== false || document.activeElement !== document.body) return;
    lastFocused.current = null;
    trigger.current?.focus({ preventScroll: true });
  });

  const collapse = () => {
    setExpanded(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const removeAnswered = async (answer: UserQuestionRequest) => {
    if (answer.state === "pending") return;
    await cache.cancelQueries({ queryKey: questionInboxQueryKey });
    cache.setQueryData<typeof inbox.data>(questionInboxQueryKey, data => data && {
      ...data, questions: data.questions.filter(question => question.question_id !== answer.question_id)
    });
    void cache.invalidateQueries({ queryKey: questionInboxQueryKey });
  };

  return <>
    <header className="office-hud" data-tauri-drag-region={draggable ? "" : undefined}>
      {children}
      <span className="sr-only" role="status">{count > 0 ? `${count} pending ${count === 1 ? "request" : "requests"} in your inbox.` : ""}</span>
      {inbox.isEnabled && <button ref={trigger} type="button" className="desktop-sidebar-toggle office-inbox-toggle"
        aria-controls={panelId} aria-expanded={expanded} aria-label={`Attention inbox, ${count} pending`}
        title={expanded ? "Collapse inbox" : "Expand inbox"} onClick={() => setExpanded(!expanded)}
        onKeyDown={event => { if (event.key === "Escape" && expanded) collapse(); }}>
        <PanelRight size={20} aria-hidden="true" />
        {count > 0 && <span className={styles.count} aria-hidden="true">{count}</span>}
      </button>}
    </header>
    <div className={styles.dock} inert={!expanded} onFocusCapture={event => {
      if (event.target instanceof HTMLElement) lastFocused.current = event.target;
    }} onKeyDown={event => {
      if (event.key !== "Escape" || (event.target as Element).closest("dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      collapse();
    }}>
      <QuestionInbox requests={questions} native={native} expanded={expanded} onExpandedChange={setExpanded}
        officePanel={{ id: panelId, className: styles.panel, stale: inbox.isError, loading: inbox.isPending,
          control: expanded && inbox.isSuccess ? control : undefined }} onAnswered={removeAnswered} />
    </div>
  </>;
}
