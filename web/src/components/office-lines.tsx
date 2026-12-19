"use client";

import { useLayoutEffect, useState, type RefObject } from "react";
import { officeAnchor } from "./office-exchanges";
import { officeCoordinates } from "@/lib/office-coordinates";
import type { ThreadSummary } from "@/lib/office";

type Point = { x:number; y:number; left:number; right:number; top:number };
type Wire = { post:ThreadSummary; path:string; live:boolean };
type Props = {
  floor:RefObject<HTMLDivElement|null>;
  threads:ThreadSummary[];
  recent:ThreadSummary[];
  label:(post:ThreadSummary)=>string;
  onOpen:(post:ThreadSummary)=>void;
};

// Shared cables follow the back wall or the aisle. A private line joins
// the two people directly and follows them during a walk.
function route(a:Point, b:Point, direct:boolean, lane:number) {
  const start = "M" + a.x + "," + a.y;
  const end = b.x + "," + b.y;
  if (a.top === b.top) {
    const lift = direct ? 62 : 36;
    return start + " C" + a.x + "," + (a.y-lift) + " " + b.x + "," + (b.y-lift) + " " + end;
  }
  // Keep the entire vertical section in a gutter, away from member labels
  // and controls. On narrow screens the two types use opposite sides.
  const sign = b.y > a.y ? 1 : -1;
  const gap = 4 + lane * 2;
  const x = a.left===b.left ? (direct ? a.left-gap : a.right+gap) : Math.min(a.right,b.right)+(direct ? 18 : 6);
  const lift = direct ? 62 : 14;
  return start + " C" + a.x + "," + (a.y-lift) + " " + x + "," + (a.y-lift) + " " + x + "," + (a.y+sign*20)
    + " V" + (b.y-sign*20) + " C" + x + "," + (b.y-lift) + " " + b.x + "," + (b.y-lift) + " " + end;
}

export function OfficeLines({floor,threads,recent,label,onOpen}:Props) {
  const [lines,setLines] = useState<Wire[]>([]);
  useLayoutEffect(() => {
    const grid = floor.current;
    if (!grid) return;
    const shared = threads.filter(p => !p.recipientId && p.to !== "*" && p.from !== p.to);
    const calls = recent.filter(p => p.recipientId);
    const routes = [...shared,...calls];
    let frame = 0;
    const draw = () => {
      const local = officeCoordinates(grid);
      const rooms = new Map(Array.from(grid.querySelectorAll<HTMLElement>("[data-department]"), room => [room.dataset.department, room]));
      const anchor = (department:string,member?:string):Point|undefined => {
        const room = rooms.get(department);
        const tile = room?.getBoundingClientRect();
        const point = room && officeAnchor(room, member)?.getBoundingClientRect();
        if (tile && point) return { x:local.x(point.left + point.width / 2), y:local.y(point.top + point.height / 2),
          left:local.x(tile.left), right:local.x(tile.right), top:local.y(tile.top) };
      };
      setLines(routes.flatMap((post,i) => {
        const a = anchor(post.from,post.recipientId ? post.definitionId : undefined);
        const b = anchor(post.to,post.recipientId);
        if (!a || !b) return [];
        const live = !!post.recipientId || recent.some(p => !p.recipientId &&
          ((post.from===p.from && post.to===p.to) || (post.from===p.to && post.to===p.from)));
        return [{post, live, path:route(a,b,!!post.recipientId,i%3)}];
      }));
      cancelAnimationFrame(frame);
      if (calls.length && grid.querySelector("[data-office-traveler]")) frame = requestAnimationFrame(draw);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(grid);
    grid.querySelectorAll("[data-department],[data-office-router]").forEach(node => observer.observe(node));
    // Adding the traveler can happen after layout, without resizing its room.
    const moves = new MutationObserver(draw);
    // Moving a widget can rearrange same-size rooms without a resize event.
    const layout = grid.querySelector("[data-widget-view=offices]");
    if (layout) moves.observe(layout, { attributeFilter: ["data-office-layout"] });
    if (calls.length) grid.querySelectorAll("[data-department]").forEach(node => moves.observe(node,{childList:true,subtree:true}));
    return () => { observer.disconnect(); moves.disconnect(); cancelAnimationFrame(frame); };
  },[floor,threads,recent]);
  return <svg className="office-lines" width="100%" height="100%">
    {lines.map(({post,path,live}) => <g key={post.id} data-live={live} data-private={!!post.recipientId}>
      <path d={path} stroke="#29263c" strokeWidth="5"/>
      <path d={path} stroke={post.recipientId ? "#ffcd76" : "#62dcca"} strokeWidth="2.5"/>
      {live && <path d={path} className="office-pulse" stroke="#fff9de" strokeWidth="3" strokeDasharray="5 23"/>}
      <path d={path} className="office-wire" stroke="transparent" strokeWidth="16" tabIndex={0} role="button"
        aria-label={"Open " + label(post)} onClick={() => onOpen(post)}
        onKeyDown={event => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(post); }
        }}><title>{label(post)}</title></path>
    </g>)}
  </svg>;
}
