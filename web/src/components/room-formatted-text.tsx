import { Fragment, useState, type ReactNode } from "react";
import type { RoomTextMark, RoomTextStyle } from "../../../mcp/agent-control/src/rooms/types";
import styles from "./room-formatted-text.module.css";

type Slice = { start: number; text: string; styles: RoomTextStyle[]; href?: string };
type Group = { spoiler: boolean; href?: string; slices: Slice[] };

function splitBody(text: string, marks: RoomTextMark[]) {
  const edges = new Map<number, { opens: RoomTextMark[]; closes: RoomTextMark[] }>();
  const edge = (offset: number) => {
    const existing = edges.get(offset);
    if (existing) return existing;
    const newEdge = { opens: [], closes: [] };
    edges.set(offset, newEdge);
    return newEdge;
  };
  edge(text.length);
  for (const mark of marks) {
    if (!Number.isSafeInteger(mark.start) || !Number.isSafeInteger(mark.end) || mark.start < 0 || mark.end <= mark.start || mark.end > text.length) continue;
    edge(mark.start).opens.push(mark);
    edge(mark.end).closes.push(mark);
  }
  const links = new Map<RoomTextMark, string>();
  const active = new Map<RoomTextStyle, number>();
  const slices: Slice[] = [];
  let start = 0;
  for (const [end, { opens, closes }] of [...edges].sort(([left], [right]) => left - right)) {
    if (end > start) slices.push({ start, text: text.slice(start, end), styles: [...active.keys()], href: links.values().next().value });
    for (const mark of closes) {
      if (mark.style === "link") links.delete(mark);
      else if (active.get(mark.style) === 1) active.delete(mark.style);
      else active.set(mark.style, (active.get(mark.style) ?? 0) - 1);
    }
    for (const mark of opens) {
      if (mark.style === "link") {
        try {
          const url = new URL(mark.href);
          if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) links.set(mark, url.href);
        } catch { /* Leave invalid destinations as text. */ }
      } else active.set(mark.style, (active.get(mark.style) ?? 0) + 1);
    }
    start = end;
  }
  return slices;
}

function groupSlices(slices: Slice[], bySpoiler: boolean) {
  const groups: Group[] = [];
  for (const slice of slices) {
    const spoiler = bySpoiler && slice.styles.includes("spoiler");
    const href = spoiler ? undefined : slice.href;
    const previous = groups.at(-1);
    if (previous && previous.spoiler === spoiler && previous.href === href) previous.slices.push(slice);
    else groups.push({ spoiler, href, slices: [slice] });
  }
  return groups;
}

function styledSlice({ text, styles: marks }: Slice) {
  let content: ReactNode = text;
  if (marks.includes("code")) content = <code className={styles.code}>{content}</code>;
  if (marks.includes("italic")) content = <em>{content}</em>;
  if (marks.includes("underline")) content = <u>{content}</u>;
  if (marks.includes("strike")) content = <s>{content}</s>;
  if (marks.includes("quote")) content = <span className={styles.quote}>{content}</span>;
  if (marks.includes("mention")) return <strong className={styles.mention}>{content}</strong>;
  return marks.includes("bold") ? <strong>{content}</strong> : content;
}

function Spoiler({ slices }: { slices: Slice[] }) {
  const [revealed, setRevealed] = useState(false);
  return revealed ? <>{groupSlices(slices, false).map(renderGroup)}</>
    : <button className={styles.spoiler} type="button" onClick={() => setRevealed(true)}>Show hidden text</button>;
}

function renderGroup(group: Group) {
  const key = group.slices[0].start;
  if (group.spoiler) return <Spoiler key={key} slices={group.slices}/>;
  const content = group.slices.map(slice => <Fragment key={slice.start}>{styledSlice(slice)}</Fragment>);
  if (group.href) return <a key={key} className={styles.link} href={group.href} target="_blank" rel="noopener noreferrer">{content}</a>;
  return <Fragment key={key}>{content}</Fragment>;
}

export function RoomFormattedText({ text, formatting }: { text: string; formatting?: RoomTextMark[] }) {
  if (!formatting?.length) return text;
  return <>{groupSlices(splitBody(text, formatting), true).map(renderGroup)}</>;
}
