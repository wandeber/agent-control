import { useEffect, useMemo, useRef, useState } from "react";
import type { SceneMember } from "./office-motion";

export type BreakActivity = "coffee" | "sofa" | "stroll" | "rest";

const pick = <T,>(values: T[]) => values[Math.floor(Math.random() * values.length)];

// Assign one person at a time, independently of the activity feed's refresh
// rate. The sofa, machine and stretch of floor by the door are shared.
export function useBreaks(members: SceneMember[]) {
  const [activities, setActivities] = useState(new Map<string, BreakActivity>());
  const idle = members.filter(m => m.state === "idle" && !m.visiting);
  const roster = useRef<SceneMember[]>([]);
  const occupied = idle.length > 0;
  useEffect(() => {
    roster.current = idle;
  });
  useEffect(() => {
    if (!occupied) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const due = new Map<string, number>();
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      timer = setTimeout(tick, 1900 + Math.random() * 2300);
      if (document.hidden || reduced.matches) return;
      const now = Date.now();
      const present = new Set(roster.current.map(m => m.definitionId));
      for (const id of due.keys()) if (!present.has(id)) due.delete(id);
      const ready = roster.current.filter(m => !m.signal && !m.incoming && (due.get(m.definitionId) ?? 0) <= now);
      if (!ready.length) return;
      const id = pick(ready).definitionId;
      const random = Math.random();
      due.set(id, now + 12000 + Math.random() * 13000);
      setActivities(previous => {
        const used = new Set(previous.values());
        const options: BreakActivity[] = ["coffee", "sofa", "stroll"];
        const choices = options.filter(a => !used.has(a));
        if (previous.has(id)) choices.push("rest");
        if (!choices.length) return previous;
        const activity = choices[Math.floor(random * choices.length)];
        const next = new Map(previous);
        if (activity === "rest") next.delete(id);
        else next.set(id, activity);
        return next;
      });
    }
    timer = setTimeout(tick, 900 + Math.random() * 2100);
    return () => clearTimeout(timer);
  }, [occupied]);

  // Release a reservation immediately on work, a visit or departure.
  const available = new Set(idle.map(m => m.definitionId));
  if (Array.from(activities.keys()).some(id => !available.has(id))) {
    setActivities(new Map([...activities].filter(([id]) => available.has(id))));
  }
  return useMemo(() => members.map<SceneMember>(member => {
    if (member.state !== "idle" || member.visiting) return member;
    const activity = activities.get(member.definitionId) ?? "rest";
    // Office channel visits avoid the doorway. Observed deliveries meet the
    // receiver at the spot they actually occupied when the message arrived.
    return { ...member, activity: activity === "stroll" && member.signal?.kind === "listen" && !member.incoming ? "rest" : activity };
  }), [members, activities]);
}
