import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ThreadSummary } from "@/lib/office";
import { officeCoordinates } from "@/lib/office-coordinates";

export interface Exchange extends ThreadSummary {
  token: string;
  starts: number;
  ends: number;
}

export const isVisit = (post: ThreadSummary) => !!post.recipientId && post.from === post.to;
export const flies = (post: ThreadSummary) => post.from !== post.to && post.to !== "*";
const participants = (post: ThreadSummary) => [
  ...(post.definitionId ? [post.from + "/" + post.definitionId] : []),
  ...(post.recipientId ? [post.to + "/" + post.recipientId] : [])
];

// Serialize scenes involving the same person. Other desks can act in parallel.
// Backlogged exchanges stay available in history instead of playing minutes late.
function schedule(queue: Exchange[], incoming: ThreadSummary[], now: number, replay: boolean) {
  const next = queue.filter(p => p.ends > now);
  const available = new Map<string, number>();
  for (const post of next) for (const member of participants(post)) available.set(member, post.ends);
  for (const post of incoming) {
    const people = participants(post);
    const starts = Math.max(now, ...people.map(id => available.get(id) ?? 0));
    if (starts > now + 15_000) continue;
    const ends = starts + (isVisit(post) ? 8400 : flies(post) ? 4800 : 3600);
    for (const member of people) available.set(member, ends);
    next.push({ ...post, token: post.id + "/" + (replay ? now : "live"), starts, ends });
  }
  return next;
}

export function useExchanges(companyId: string | undefined, posts: ThreadSummary[] | undefined,
  replay?: {post:ThreadSummary;until:number}) {
  const seen = useRef({ companyId, last: 0, replay: 0 });
  const [queue, setQueue] = useState<Exchange[]>([]);
  const [at, tick] = useState(Date.now);
  useEffect(() => {
    const reset = seen.current.companyId !== companyId;
    if (reset) seen.current = { companyId, last: 0, replay: 0 };
    const cursor = seen.current;
    const now = Date.now();
    const playing = replay?.post.companyId === companyId && replay && replay.until > now && replay.until !== cursor.replay;
    const updates = (posts ?? []).filter(post => post.companyId === companyId && post.id > cursor.last);
    for (const post of updates) cursor.last = Math.max(cursor.last, post.id);
    if (!playing && !updates.length && !reset) return;
    if (playing) cursor.replay = replay.until;
    const incoming = playing ? [replay.post] : updates
      .filter(p => now - p.createdAt < 12_000 && (p.definitionId || flies(p)))
      .sort((a,b) => a.id - b.id);
    tick(now);
    setQueue(q => schedule(reset || playing ? [] : q, incoming, now, !!playing));
  }, [companyId, posts, replay]);

  useEffect(() => {
    const next = Math.min(...queue.flatMap(p => [p.starts, p.ends]).filter(t => t > at));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => tick(Math.max(next, Date.now())), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [queue, at]);

  return queue.filter(p => p.companyId === companyId && p.starts <= at && p.ends > at);
}

export function officeAnchor(room: HTMLElement, id?: string) {
  if (!id) return room.querySelector("[data-office-router]");
  const key = CSS.escape(id);
  return room.querySelector('[data-office-traveler="' + key + '"]') ??
    room.querySelector('[data-office-agent="' + key + '"] [data-office-sprite]');
}

type Point = { x: number; y: number };
function arc(a: Point, b: Point, lift: number, t: number) {
  // The sideways bow keeps vertical flights clear of the faces at both ends.
  const wave = 4 * t * (1 - t);
  const vertical = Math.abs(b.x - a.x) < Math.abs(b.y - a.y);
  const dx = vertical ? (b.x > a.x ? -1 : 1) * lift * .62 : 0;
  return { x: a.x + (b.x - a.x) * t + dx * wave, y: a.y + (b.y - a.y) * t - lift * wave };
}

// Pivot the arm on the side of the actual flight. Atlas characters have a
// single image, so they lean into the toss or catch instead.
function gesture(actor: Element, side: number, catching: boolean, start: number) {
  const hand = actor.querySelector('[data-office-hand="' + (side > 0 ? "right" : "left") + '"]');
  const target = hand ?? actor.firstElementChild;
  if (!target || actor.hasAttribute("data-office-traveler")) return;
  const origin = hand ? (side > 0 ? "42px 36px" : "21px 36px") : "50% 88%";
  const peak = hand ? -110 * side : 10 * side;
  const angles = catching ? [0, peak, peak * .45, 0] : [0, -peak * .22, peak, 0];
  return target.animate(angles.map(angle => ({ transformOrigin: origin, rotate: angle + "deg" })), {
    duration: 600, delay: start - Date.now() + (catching ? 2030 : 0), easing: "steps(12, end)"
  });
}

function Plane({ exchange, floor }: { exchange: Exchange; floor: RefObject<HTMLDivElement | null> }) {
  const plane = useRef<SVGGElement>(null);
  const trail = useRef<SVGPathElement>(null);
  useLayoutEffect(() => {
    const grid = floor.current;
    const paper = plane.current;
    const ink = trail.current;
    if (!grid || !paper || !ink || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const find = (id: string) => grid.querySelector<HTMLElement>('[data-department="' + CSS.escape(id) + '"]');
    const from = find(exchange.from);
    const to = find(exchange.to);
    if (!from || !to) return;
    const senderSprite = officeAnchor(from, exchange.definitionId);
    const receiverSprite = officeAnchor(to, exchange.recipientId);
    if (!senderSprite || !receiverSprite) return;
    const direction = receiverSprite.getBoundingClientRect().left >= senderSprite.getBoundingClientRect().left ? 1 : -1;
    const launch = exchange.definitionId && gesture(senderSprite, direction, false, exchange.starts);
    const catchPlane = exchange.recipientId && gesture(receiverSprite, -direction, true, exchange.starts);
    let frame = 0;
    const draw = () => {
      const elapsed = Date.now() - exchange.starts - 360;
      const t = Math.min(1, Math.max(0, elapsed / 1950));
      if (t >= 1) {
        ink.style.opacity = paper.style.opacity = "0";
        return;
      }
      frame = requestAnimationFrame(draw);
      if (t <= 0) return;
      const local = officeCoordinates(grid);
      const sender = officeAnchor(from, exchange.definitionId)?.getBoundingClientRect();
      const recipient = officeAnchor(to, exchange.recipientId)?.getBoundingClientRect();
      if (!sender || !recipient) { ink.style.opacity = paper.style.opacity = "0"; return; }
      const side = recipient.left >= sender.left ? 1 : -1;
      const a = { x: local.x(sender.left + sender.width * (.5 + .21 * side)), y: local.y(sender.top + sender.height * .55) };
      const b = { x: local.x(recipient.left + recipient.width * (.5 - .19 * side)), y: local.y(recipient.top + recipient.height * .45) };
      const lift = Math.min(190, Math.max(50, Math.min(a.y, b.y) - 25), Math.hypot(a.x - b.x, a.y - b.y) * .32);
      const position = (progress: number) => arc(a, b, lift, progress);
      const p = position(t);
      const forward = position(t + .001);
      const angle = Math.atan2(forward.y - p.y, forward.x - p.x) * 180 / Math.PI;
      paper.setAttribute("transform", "translate(" + p.x + " " + p.y + ") rotate(" + angle + ") scale(" + (1 + Math.sin(t*Math.PI)*.35) + " " + side * (1 + Math.sin(t*Math.PI)*.35) + ")");
      const path = Array.from({length: 10}, (_,i) => position(Math.max(0,t - (9-i)*.024)));
      ink.setAttribute("d","M" + path.map(pt => pt.x + "," + pt.y).join(" L"));
      ink.style.opacity = paper.style.opacity = String(Math.min(1,t * 13,(1-t) * 15));
    };
    draw();
    return () => {
      cancelAnimationFrame(frame);
      if (launch) launch.cancel();
      if (catchPlane) catchPlane.cancel();
    };
  }, [exchange, floor]);
  return <g>
    <path ref={trail} fill="none" stroke="#fff9cd" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="3 7" opacity="0"/>
    <g ref={plane} opacity="0" data-paper-plane={exchange.id}>
      <path d="M-17-10 20 0-13 12-10 2Z" fill="#e1efff" stroke="#352e51" strokeWidth="2.2" strokeLinejoin="round"/>
      <path d="M-10 2 17 0-6 7-10 12Z" fill="#82a8dc"/>
      <path d="M-16-9 16 0-9 1Z" fill="#fffdf1"/>
      <path d="M-10 2 14 0-7 5" fill="#adc6ef" stroke="#52658d" strokeWidth="1.3"/>
    </g>
  </g>;
}

export function PaperFlights({ exchanges, floor }: { exchanges: Exchange[]; floor: RefObject<HTMLDivElement | null> }) {
  const flights = exchanges.filter(flies);
  if (!flights.length) return null;
  return <svg aria-hidden="true" className="office-flights" width="100%" height="100%">
    {flights.map(p => <Plane key={p.token} exchange={p} floor={floor}/>)}
  </svg>;
}
