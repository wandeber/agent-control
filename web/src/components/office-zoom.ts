import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

function initialView(key: string | undefined, count: number) {
  const saved = key && localStorage.getItem(key);
  return { key, outside: saved ? saved === "outside" : count > 6 };
}

function departmentAt(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLElement>("[data-department]")?.dataset.department : undefined;
}

export function useOfficeZoom(id: string | undefined, count: number, paused: boolean, onZoom?: (out: boolean, target?: string) => void) {
  const stage = useRef<HTMLDivElement>(null);
  const key = id && "agent-control.office.zoom." + id;
  const [view, setView] = useState(() => initialView(key, count));
  const lastTarget = useRef<string>(undefined);
  const changing = useRef(false);
  // A feed refresh during a pinch must not reset its starting distance.
  const onChange = useRef(onZoom);
  useLayoutEffect(() => { onChange.current = onZoom; }, [onZoom]);
  if (view.key !== key) setView(initialView(key, count));
  const { outside } = view;

  const showOutside = useCallback((out: boolean) => {
    if (key) localStorage.setItem(key, out ? "outside" : "inside");
    setView(current => current.key === key && current.outside === out ? current : { key, outside: out });
  }, [key]);

  const zoom = useCallback((out: boolean, requested?: string) => {
    const scene = stage.current;
    const scroller = scene?.closest<HTMLElement>(".office-shell");
    if (!scene || !scroller || outside === out || changing.current) return;
    const targets = () => Array.from(scene.querySelectorAll<HTMLElement>("[data-department]:not([inert])"));
    const bounds = scroller.getBoundingClientRect();
    const header = scroller.querySelector(".office-hud")?.getBoundingClientRect().height ?? 56;
    const center = bounds.top + scroller.clientHeight / 2;
    const rooms = targets();
    const focused = departmentAt(document.activeElement);
    const preferred = focused ?? lastTarget.current;
    // Keep the selected room when the toolbar takes focus. If the user has
    // scrolled away, use a visible room instead of flying back to the old one.
    const rank = (node: HTMLElement) => {
      const rect = node.getBoundingClientRect();
      if (node.dataset.department === preferred && rect.bottom > bounds.top + header && rect.top < bounds.bottom) return -1;
      return out ? Math.abs(rect.top + rect.height / 2 - center) : Math.max(0, rect.top - bounds.top);
    };
    const from = rooms.find(room => room.dataset.department === requested) ??
      rooms.map(node => ({ node, rank: rank(node) })).sort((a,b) => a.rank - b.rank)[0]?.node;
    const department = from?.dataset.department;
    lastTarget.current = department;
    let to: HTMLElement | undefined;
    const update = () => {
      changing.current = false;
      if (stage.current !== scene) return;
      flushSync(() => {
        onChange.current?.(out, requested ?? (preferred === department ? preferred : undefined));
        setView({key, outside:out});
      });
      if (key) localStorage.setItem(key, out ? "outside" : "inside");
      const next = targets();
      to = next.find(room => room.dataset.department === department);
      if (out) scroller.scrollTop = 0;
      // General spans the whole building. Focusing the first window would
      // accidentally turn a round trip with − and + into a project filter.
      if (out && !to) {
        scroller.querySelector<HTMLElement>(".office-zoom")?.focus({ preventScroll: true });
        return;
      }
      to ??= next[0];
      if (!to) return;
      const tall = to.offsetHeight + header > scroller.clientHeight;
      to.scrollIntoView({ block: out ? "nearest" : tall ? "start" : "center", behavior:"instant" });
      const focus = out ? to : to.querySelector<HTMLButtonElement>(".office-sign > button");
      focus?.focus({ preventScroll:true });
    };

    // Match the clicked window to its own room across the two layouts.
    if (!from || !document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      update();
      return;
    }
    from.style.viewTransitionName = "office-target";
    changing.current = true;
    const transition = document.startViewTransition(() => {
      update();
      if (to) to.style.viewTransitionName = "office-target";
    });
    void transition.finished.finally(() => {
      from.style.viewTransitionName = "";
      if (to) to.style.viewTransitionName = "";
    });
  }, [key, outside]);

  useEffect(() => {
    const scene = stage.current;
    if (!scene || paused) return;
    const keys = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented || event.repeat) return;
      if ((event.target as Element)?.closest?.("input,textarea,select,[contenteditable=true],.office-popover,.question-inbox,dialog,[data-office-viewport]")) return;
      if (event.key === "-" || event.key === "+" || event.key === "=") {
        event.preventDefault();
        zoom(event.key === "-");
      }
    };
    let delta = 0;
    let last = 0;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.metaKey || (event.target as Element).closest("dialog,.office-popover,[data-office-viewport]")) return;
      event.preventDefault();
      if (event.timeStamp - last > 180) delta = 0;
      last = event.timeStamp;
      delta += event.deltaY;
      if (Math.abs(delta) >= 9) zoom(delta > 0, departmentAt(event.target));
    };
    const span = (touches: TouchList) => Math.hypot(
      touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
    let initial = 0;
    let target: string | undefined;
    const start = (event: TouchEvent) => {
      initial = event.touches.length === 2 && !(event.target as Element).closest("[data-office-viewport]") ? span(event.touches) : 0;
      if (initial) {
        const [a,b] = event.touches;
        target = departmentAt(document.elementFromPoint((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2));
      }
    };
    const move = (event: TouchEvent) => {
      if (event.touches.length !== 2 || !initial) return;
      event.preventDefault();
      const ratio = span(event.touches) / initial;
      if (ratio < .84 || ratio > 1.18) {
        zoom(ratio < 1, target);
        initial = 0;
      }
    };
    document.addEventListener("keydown",keys);
    scene.addEventListener("wheel",wheel,{passive:false});
    scene.addEventListener("touchstart",start,{passive:true});
    scene.addEventListener("touchmove",move,{passive:false});
    return () => {
      document.removeEventListener("keydown",keys);
      scene.removeEventListener("wheel",wheel);
      scene.removeEventListener("touchstart",start);
      scene.removeEventListener("touchmove",move);
    };
  },[paused,zoom]);
  return { stage, outside, zoom, showOutside };
}
