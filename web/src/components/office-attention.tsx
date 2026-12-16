"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Inbox } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { questionInboxQueryKey, useQuestionInbox } from "@/lib/api";
import type { UserQuestionRequest } from "@/lib/types";
import { QuestionInbox } from "./user-questions";
import styles from "./office-attention.module.css";

export function OfficeAttention({ office }: { office: RefObject<HTMLElement | null> }) {
  const inbox = useQuestionInbox();
  const cache = useQueryClient();
  const [collapsed, setCollapsed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const lastFocused = useRef<HTMLElement>(null);
  const panelId = useId();
  const questions = inbox.data?.questions.filter(question => question.state === "pending") ?? [];
  const native = inbox.data?.native ?? [];
  const count = questions.length + native.length;

  useEffect(() => { if (!count) setCollapsed(false); }, [count]);
  useLayoutEffect(() => {
    // A reply from any client can remove the focused card while it is open.
    if (lastFocused.current?.isConnected !== false || document.activeElement !== document.body) return;
    lastFocused.current = null;
    const target = trigger.current ?? office.current?.querySelector<HTMLButtonElement>(".office-company > button");
    target?.focus({ preventScroll: true });
  });

  const setExpanded = (expanded: boolean) => {
    setCollapsed(!expanded);
    if (!expanded) trigger.current?.focus({ preventScroll: true });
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
    <span className="sr-only" role="status">{count > 0 ? `${count} pending ${count === 1 ? "request" : "requests"} in your inbox.` : ""}</span>
    {count > 0 && <div className={styles.hud} onFocusCapture={event => {
      if (event.target instanceof HTMLElement) lastFocused.current = event.target;
    }} onKeyDown={event => {
      if (event.key !== "Escape" || collapsed || (event.target as Element).closest("dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      setExpanded(false);
    }}>
      <button ref={trigger} type="button" className={styles.trigger} aria-controls={panelId} aria-expanded={!collapsed}
        aria-label={`Attention inbox, ${count} pending`} onClick={() => setExpanded(collapsed)}>
        <span className={styles.icon} aria-hidden="true"><Inbox size={16} strokeWidth={2.2} /></span>
        <span className={styles.label}>Inbox</span>
        <span className={styles.count} aria-hidden="true">{count}</span>
      </button>
      <QuestionInbox requests={questions} native={native} expanded={!collapsed} onExpandedChange={setExpanded}
        officePanel={{ id: panelId, className: styles.panel, stale: inbox.isError }} onAnswered={removeAnswered} />
    </div>}
  </>;
}
