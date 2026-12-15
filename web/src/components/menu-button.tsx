import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import styles from "./menu-button.module.css";

export function MenuButton({ label, trigger, children, className, panelClassName }: {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
  className: string;
  panelClassName: string;
}) {
  const [phase, setPhase] = useState<"closed" | "open" | "closing">("closed");
  const expanded = phase === "open";
  const wrapper = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (phase === "closing") {
      // Retain the inert panel for its exit transition. A quick reopen cancels removal.
      const transitions = panel.current?.getAnimations() ?? [];
      if (!transitions.length) { setPhase("closed"); return; }
      let cancelled = false;
      void Promise.allSettled(transitions.map(animation => animation.finished)).then(() => {
        if (!cancelled) setPhase("closed");
      });
      return () => { cancelled = true; };
    }
    if (phase !== "open") return;
    const dismiss = (event: Event) => {
      if (!wrapper.current?.contains(event.target as Node)) setPhase("closing");
    };
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setPhase("closing"); toggle.current?.focus(); }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", close);
    };
  }, [phase]);

  return <div ref={wrapper} className={className}>
    <button ref={toggle} type="button" aria-label={label} title={label} aria-expanded={expanded}
      aria-controls={expanded ? id : undefined} onClick={() => setPhase(expanded ? "closing" : "open")}>
      {trigger}
    </button>
    {phase !== "closed" && <div ref={panel} id={id} className={styles.panel + " " + panelClassName}
      inert={!expanded} onClick={event => {
        if ((event.target as Element).closest("button")) { toggle.current?.focus(); setPhase("closing"); }
      }}>{children}</div>}
  </div>;
}
