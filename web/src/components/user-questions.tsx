"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Expand, X, Check, ChevronDown, ChevronLeft, ChevronRight, Inbox, MessageCircleQuestion } from "lucide-react";
import { answerUserQuestion, reviewMediaUrl } from "@/lib/api";
import { useConsoleSelection } from "./console-selection";
import { useInboxCard, type InboxControl } from "./office-inbox-control";
import type { NativeQuestionGroup } from "@/lib/activity";
import type { UserQuestionAnswers, UserQuestionRequest } from "@/lib/types";

export function QuestionBadge({ count, avatar = false }: { count: number; avatar?: boolean }) {
  if (!count) return null;
  const label = `${count} pending ${count === 1 ? "question" : "questions"}`;
  return <span role="img" aria-label={label} title={label} className={`question-badge${avatar ? " question-avatar" : ""}`}>
    <MessageCircleQuestion aria-hidden="true" className={avatar ? "size-4" : "size-3.5"} />
    {!avatar && count > 1 ? <span>{count}</span> : null}
  </span>;
}

export function QuestionInbox({ requests, native = [], expanded, onExpandedChange, onSelectAgent, onAnswered, officePanel }: {
  requests: UserQuestionRequest[];
  native?: NativeQuestionGroup[];
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onSelectAgent?: (request: UserQuestionRequest) => void;
  onAnswered?: (question: UserQuestionRequest) => void;
  officePanel?: { id: string; className: string; stale: boolean; loading?: boolean; control?: InboxControl };
}) {
  const pending = [
    ...requests.filter(request => request.state === "pending"),
    ...native.map(group => ({ question_id: group.activityId, agent_title: group.name, group }))
  ];
  const [cursor, setCursor] = useState({ id: pending[0]?.question_id, index: 0 });
  const selectedIndex = pending.findIndex(request => request.question_id === cursor.id);
  const page = selectedIndex >= 0 ? selectedIndex : Math.max(0, Math.min(cursor.index, pending.length - 1));
  const selectedId = pending[page]?.question_id;
  const body = useRef<HTMLDivElement>(null);
  const inOffice = Boolean(officePanel);
  useEffect(() => {
    setCursor(previous => previous.id === selectedId && previous.index === page ? previous : { id: selectedId, index: page });
  }, [selectedId, page]);
  useLayoutEffect(() => {
    if (inOffice && body.current) body.current.scrollTop = 0;
  }, [inOffice, selectedId]);
  const previousIds = useRef(new Set<string>());
  const pendingIds = JSON.stringify(pending.map(request => request.question_id));
  useEffect(() => {
    const next = new Set<string>(JSON.parse(pendingIds));
    const arriving = [...next].filter(id => !previousIds.current.has(id));
    if (arriving.length) {
      onExpandedChange(true);
      // A waiting native notice must not hide a new actionable request from
      // someone using voice. Keep a request being edited in the foreground.
      if (inOffice && native.some(group => group.activityId === selectedId)) {
        const first = requests.find(request => arriving.includes(request.question_id));
        if (first) setCursor({ id: first.question_id, index: 0 });
      }
    }
    previousIds.current = next;
  }, [pendingIds, onExpandedChange, inOffice, native, selectedId, requests]);
  if (!pending.length && !inOffice) return null;
  return <aside id={officePanel?.id} className={officePanel ? `question-inbox ${officePanel.className}` : "question-inbox"}
    hidden={!expanded} aria-label="Questions from your agents">
    <header className="question-inbox-heading">
      {inOffice ? <><Inbox size={17} aria-hidden="true" /><h2>Inbox</h2></>
        : <><MessageCircleQuestion className="size-4" aria-hidden="true" /><h2>Questions for you</h2></>}
      {(!inOffice || pending.length > 1) && <nav className="question-inbox-pagination" aria-label="Question navigation">
        <button type="button" aria-label="Previous question" title="Previous question" disabled={page === 0} onClick={() => setCursor({ id: pending[page - 1].question_id, index: page - 1 })}><ChevronLeft className="size-3.5" /></button>
        <span aria-label={`Question ${page + 1} of ${pending.length}`}>{page + 1} / {pending.length}</span>
        <button type="button" aria-label="Next question" title="Next question" disabled={page === pending.length - 1} onClick={() => setCursor({ id: pending[page + 1].question_id, index: page + 1 })}><ChevronRight className="size-3.5" /></button>
      </nav>}
      {!inOffice && <button type="button" aria-label="Collapse questions" title="Collapse questions" aria-expanded={expanded} onClick={() => onExpandedChange(false)}>
        <ChevronDown className="size-4" aria-hidden="true" />
      </button>}
    </header>
    {inOffice ? officePanel?.stale && pending.length > 0 && <p className="question-inbox-connection" role="status">Showing requests from the last successful refresh.</p>
      : <p className="sr-only" role="status">{pending.map(request => `${request.agent_title} has a question`).join(". ")}</p>}
    <div ref={body} className="question-inbox-body" hidden={!expanded}>
      {!pending.length && <p className="question-inbox-empty" role="status">
        <Inbox size={32} strokeWidth={1.5} aria-hidden="true" />
        {officePanel?.loading ? "Checking your inbox…" : officePanel?.stale ? "Could not refresh your inbox." : "No pending requests"}
      </p>}
      {/* Keep each form mounted so paging and live updates preserve unfinished answers. */}
      {pending.map((request, index) => <div key={request.question_id} hidden={index !== page}>
        {"group" in request ? <NativeCard group={request.group} control={index === page ? officePanel?.control : undefined} /> :
          <QuestionCard request={request} control={index === page ? officePanel?.control : undefined}
            onSelectAgent={onSelectAgent} onAnswered={onAnswered} showReference={inOffice} showFiles={expanded && index === page} />}
      </div>)}
    </div>
  </aside>;
}

export function QuestionCards({ requests, native, onSelectAgent, onAnswered }: {
  requests: UserQuestionRequest[];
  native?: NativeQuestionGroup[];
  onSelectAgent?: (request: UserQuestionRequest) => void;
  onAnswered?: (question: UserQuestionRequest) => void;
}) {
  return <div className="question-cards">
    {requests.map(request => <QuestionCard key={request.question_id} request={request} onSelectAgent={onSelectAgent} onAnswered={onAnswered} />)}
    {native?.map(group => <NativeCard key={group.activityId} group={group}/>)}
  </div>;
}

function NativeCard({ group, control }: { group: NativeQuestionGroup; control?: InboxControl }) {
  const root = useRef<HTMLElement>(null);
  const [marked, setMarked] = useState<Record<string, string>>({});
  useInboxCard(control, {
    root, question_id: group.activityId,
    items: group.questions.map(({ nativeId }) => ({
      id: nativeId ?? null, selected_option_ids: nativeId && marked[nativeId] ? [marked[nativeId]] : []
    })),
    select(id, option) {
      if (!group.questions.find(question => question.nativeId === id)?.options?.some(entry => entry.id === option)) return false;
      setMarked(current => ({ ...current, [id]: option }));
      return true;
    }
  });
  const client = { "codex-cli": "Codex CLI", codex: "Codex Desktop", openchamber: "OpenChamber / OpenCode" }[group.source];
  return <article ref={root} className="question-card native-question" aria-label={`Pending question in ${client}`}>
    <div className="question-card-owner">
      <QuestionBadge count={1}/><strong>{group.name}</strong>
      <span title={group.project}>{group.project}</span>
    </div>
    {group.questions.map(({ prompt, options, nativeId }, index) => <section key={nativeId ?? index}>
      <h3 dir="auto">{prompt ?? "Question pending"}</h3>
      {options?.length ? <ol>{options.map((option, order) => <li key={order}
        data-item-id={nativeId} data-option-id={option.id} data-marked={nativeId && option.id && marked[nativeId] === option.id || undefined}>
        <span aria-hidden="true">{control && nativeId && order < 26 ? String.fromCharCode(65 + order) : order + 1}</span>
        <div dir="auto">{option.label}{option.description && <small>{option.description}</small>}</div>
      </li>)}</ol> : null}
      {nativeId && marked[nativeId] && <small role="status">Selected locally · Not sent to Codex</small>}
    </section>)}
    <p>Read only · Answer in {client}</p>
  </article>;
}

function ReviewMedia({ request, selected, select }: { request: UserQuestionRequest; selected: number; select: (index: number) => void }) {
  const files = request.attachments!;
  const [failedFile, setFailedFile] = useState<string>();
  const preview = useRef<HTMLDialogElement>(null);
  const file = files[selected];
  const src = reviewMediaUrl(request.question_id, file.id);
  const player = { crossOrigin: "anonymous" as const, controls: true, preload: "metadata", "aria-label": file.name, onError: () => setFailedFile(file.id) };
  return <section className="question-review" aria-label="Files for review">
    <div className="review-files">{files.map((entry, index) => files.length > 1 ?
      <button key={entry.id} type="button" aria-pressed={selected === index} onClick={() => {
        if (selected !== index) { setFailedFile(undefined); select(index); }
      }}>{entry.name}</button> : <strong key={entry.id}>{entry.name}</strong>)}</div>
    {!src ? <p>Open the local Agent Control console to preview this file.</p>
      : failedFile === file.id ? <p role="alert">This file could not be played or displayed. Check the format and connection.</p>
      : file.mime.startsWith("image/") ? <>
        <button type="button" className="review-zoom" aria-label={`Enlarge ${file.name}`} onClick={() => preview.current?.showModal()}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img crossOrigin="anonymous" src={src} alt={file.name} onError={() => setFailedFile(file.id)} /><Expand size={16}/>
        </button>
        <dialog ref={preview} aria-label={file.name} onClick={() => preview.current?.close()} onCancel={event => event.stopPropagation()}>
          <button type="button" aria-label="Close preview"><X size={20}/></button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img crossOrigin="anonymous" src={src} loading="lazy" alt={file.name}/>
        </dialog>
      </> : file.mime.startsWith("audio/") ? <audio key={file.id} {...player} src={src}/>
        : <video key={file.id} {...player} playsInline src={src}/>}
  </section>;
}

function QuestionCard({ request, onSelectAgent, onAnswered, showReference = false, showFiles = true, control }: {
  request: UserQuestionRequest;
  onSelectAgent?: (request: UserQuestionRequest) => void;
  onAnswered?: (question: UserQuestionRequest) => void;
  showReference?: boolean;
  showFiles?: boolean;
  control?: InboxControl;
}) {
  const root = useRef<HTMLFormElement>(null);
  const [fileIndex, setFileIndex] = useState(0);
  const { refreshCurrentScreen } = useConsoleSelection();
  const [answers, setAnswers] = useState<UserQuestionAnswers>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState<UserQuestionRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = submitted ?? request;
  const pending = current.state === "pending";
  const displayed = pending ? answers : current.answers ?? {};
  const first = request.questions[0];
  const acknowledgment = request.notice && request.questions.length === 1 && first.id === "reply" &&
    first.options?.length === 1 && first.options[0].id === "seen" ? first.options[0] : null;
  const complete = Boolean(acknowledgment) || request.questions.every(item => (answers[item.id]?.option_ids.length ?? 0) > 0 || Boolean(answers[item.id]?.text.trim()));
  const update = (id: string, patch: Partial<UserQuestionAnswers[string]>) => setAnswers(previous => ({ ...previous, [id]: { ...(previous[id] ?? { option_ids: [], text: "" }), ...patch } }));

  useInboxCard(pending && !submitting ? control : undefined, {
    root, question_id: request.question_id,
    items: request.questions.map(({ id }) => ({ id, selected_option_ids: answers[id]?.option_ids ?? [] })),
    selected_attachment_id: request.attachments?.[fileIndex]?.id,
    audioIds: request.attachments?.filter(entry => entry.mime.startsWith("audio/")).map(entry => entry.id),
    openFile: id => setFileIndex(request.attachments!.findIndex(entry => entry.id === id)),
    select(id, option) {
      const item = request.questions.find(entry => entry.id === id);
      if (acknowledgment || !item?.options?.some(entry => entry.id === option)) return false;
      const current = answers[id]?.option_ids ?? [];
      if (!current.includes(option)) update(id, { option_ids: item.multiple ? [...current, option] : [option] });
      return true;
    }
  });

  return <form ref={root} className="question-card" data-question-id={request.question_id} onSubmit={async event => {
    event.preventDefault();
    if (!pending || !complete || submitting) return;
    setSubmitting(true); setError(null);
    try {
      const question = await answerUserQuestion(request, acknowledgment
        ? { [first.id]: { option_ids: [acknowledgment.id], text: "" } } : answers);
      setSubmitted(question);
      onAnswered?.(question);
      refreshCurrentScreen();
    }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setSubmitting(false); }
  }}>
    <div className="question-card-owner">
      <QuestionBadge count={pending ? 1 : 0} />
      {onSelectAgent ? <button type="button" onClick={() => onSelectAgent(request)} title="Show this agent">{request.agent_title}</button> : <strong>{request.agent_title}</strong>}
      <span title={request.run_title}>{request.run_title}</span>
    </div>
    <h3>{request.title}{showReference && <code className="question-reference" title="Reference for a voice reply">
      #{request.question_id.replace(/^(question|inbox)_/, "").slice(0, 6).toUpperCase()}
    </code>}</h3>
    {showFiles && request.attachments?.length ? <ReviewMedia request={request} selected={fileIndex} select={setFileIndex}/> : null}
    {acknowledgment ? <>
      <p className="question-notice" dir="auto">{first.prompt}</p>
      {current.answers?.reply?.text && <p dir="auto">{current.answers.reply.text}</p>}
    </> : request.questions.map(item => <fieldset key={item.id} disabled={!pending || submitting}>
      <legend>{item.prompt}</legend>
      {item.options?.length ? <div className="question-options">{item.options.map((option, order) => <label key={option.id}
        data-item-id={item.id} data-option-id={option.id}>
        <input type={item.multiple ? "checkbox" : "radio"} name={`${request.question_id}:${item.id}`} value={option.id}
          checked={displayed[item.id]?.option_ids.includes(option.id) ?? false}
          onChange={event => update(item.id, { option_ids: item.multiple
            ? event.target.checked ? [...(answers[item.id]?.option_ids ?? []), option.id] : (answers[item.id]?.option_ids ?? []).filter(id => id !== option.id)
            : [option.id] })} />
        <span>{showReference && <b aria-hidden="true">{String.fromCharCode(65 + order)}</b>}<span>{option.label}</span>{option.description ? <small>{option.description}</small> : null}</span>
      </label>)}</div> : null}
      <textarea rows={2} maxLength={8000} aria-label={`Written answer: ${item.prompt}`} placeholder={item.options ? "Or write your own answer…" : "Your answer…"}
        value={displayed[item.id]?.text ?? ""} onChange={event => update(item.id, { text: event.target.value })} />
    </fieldset>)}
    {error ? <p role="alert" className="question-error">{error}</p> : null}
    <footer>{pending ? <button className="question-submit" type="submit" disabled={!complete || submitting}>{submitting ? "Sending…" : acknowledgment?.label ?? "Send answer"}</button>
      : <span className="question-answered"><Check className="size-3.5" />{current.state === "answered" ? "Answer saved" : "Question cancelled"}</span>}</footer>
  </form>;
}
