import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import styles from "./office-viewport.module.css";

const directions = { left: ArrowLeft, right: ArrowRight, top: ArrowUp, bottom: ArrowDown };
type Direction = keyof typeof directions;
type Indicator = { direction: Direction; key: string; label: string; count: number };
type Point = { x: number; y: number };
type Pan = Point & { id: number; left: number; top: number; active: boolean };
type Gesture = Event & { scale: number; clientX?: number; clientY?: number };

const interactive = "button,a,input,textarea,select,[role=button],[contenteditable=true],[draggable=true]";
const tileSelector = "[data-office-tile]";

function offscreenTiles(view: DOMRect, world: HTMLDivElement): Indicator[] {
  const { width, height } = view;
  if (width <= 0 || height <= 0) return [];
  const groups = new Map<Direction, Indicator & { distance: number }>();
  for (const tile of world.querySelectorAll<HTMLElement>(tileSelector)) {
    const rect = tile.getBoundingClientRect();
    const x = rect.right <= view.left ? rect.right - view.left - 1
      : rect.left >= view.left + width ? rect.left - view.left - width + 1 : 0;
    const y = rect.bottom <= view.top ? rect.bottom - view.top - 1
      : rect.top >= view.top + height ? rect.top - view.top - height + 1 : 0;
    if (!x && !y) continue;
    const direction = Math.abs(x) / width > Math.abs(y) / height ? x < 0 ? "left" : "right" : y < 0 ? "top" : "bottom";
    const current = groups.get(direction);
    const distance = Math.hypot(x, y);
    const count = (current?.count ?? 0) + 1;
    if (!current || distance < current.distance) groups.set(direction, {
      direction, key: tile.dataset.officeTile!, label: tile.dataset.officeTileLabel || "Office", count, distance
    });
    else current.count = count;
  }
  return [...groups.values()];
}

type CanvasRef = RefObject<HTMLDivElement | null>;

// The facade scrolls with the shell, while the office floor has its own pan/zoom viewport.
export function DashboardEdges({ world, viewport }: { world: CanvasRef; viewport?: CanvasRef }) {
  const overlay = useRef<HTMLDivElement>(null);
  const [indicators, setIndicators] = useState<Indicator[]>([]);
  useEffect(() => {
    const scene = world.current!;
    const shell = scene.closest<HTMLElement>(".office-shell")!;
    const hud = shell.querySelector<HTMLElement>(".office-hud");
    const scroll = viewport?.current ?? shell;
    const layer = overlay.current!;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const bounds = scroll.getBoundingClientRect();
      const container = layer.parentElement!.getBoundingClientRect();
      const top = Math.max(bounds.top, hud?.getBoundingClientRect().bottom ?? 0);
      const bottom = Math.min(bounds.top + scroll.clientHeight, shell.getBoundingClientRect().bottom);
      const view = new DOMRect(bounds.left, top, scroll.clientWidth, bottom - top);
      const next = offscreenTiles(view, scene);
      layer.style.top = Math.max(0, top - container.top) + "px";
      layer.style.bottom = Math.max(0, container.bottom - bottom) + "px";
      setIndicators(previous => previous.length === next.length && previous.every((item, index) => {
        const updated = next[index];
        return item.direction === updated.direction && item.key === updated.key && item.label === updated.label && item.count === updated.count;
      }) ? previous : next);
    };
    const update = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const observer = new ResizeObserver(update);
    observer.observe(shell);
    observer.observe(scene);
    observer.observe(scroll);
    if (hud) observer.observe(hud);
    const layout = new MutationObserver(update);
    layout.observe(viewport ? scene : scene.parentElement!, { subtree: true, attributeFilter: ["data-office-layout", "data-office-tile-label"] });
    if (viewport) layout.observe(scene.parentElement!, { attributeFilter: ["style"] });
    shell.addEventListener("scroll", update);
    scroll.addEventListener("scroll", update);
    update();
    return () => {
      observer.disconnect();
      layout.disconnect();
      shell.removeEventListener("scroll", update);
      scroll.removeEventListener("scroll", update);
      cancelAnimationFrame(frame);
    };
  }, [world, viewport]);

  const reveal = (indicator: Indicator, keyboard: boolean) => {
    const scene = world.current!;
    const tile = scene.querySelector<HTMLElement>('[data-office-tile="' + CSS.escape(indicator.key) + '"]');
    if (!tile) return;
    const scroll = viewport?.current ?? scene.closest<HTMLElement>(".office-shell")!;
    const view = overlay.current!.getBoundingClientRect();
    const destination = tile.getBoundingClientRect();
    scroll.scrollBy({
      left: viewport ? destination.left - view.left + (destination.width - view.width) / 2 : 0,
      top: destination.top - view.top + (destination.height - view.height) / 2,
      behavior: "instant"
    });
    if (keyboard) {
      const control = Array.from(tile.querySelectorAll<HTMLElement>("button:not(:disabled),a[href]")).find(node => !node.closest("[inert]"));
      (control ?? scroll).focus({ preventScroll: true });
    }
  };

  return <div ref={overlay} className={styles.edges}>
    {indicators.map(indicator => {
      const Arrow = directions[indicator.direction];
      const edge = indicator.direction === "top" ? "above" : indicator.direction === "bottom" ? "below" : "to the " + indicator.direction;
      const label = `Show ${indicator.label} ${edge}` + (indicator.count > 1 ? ` (${indicator.count} off screen)` : "");
      return <button type="button" key={indicator.direction} className={styles.edge} data-direction={indicator.direction}
        aria-label={label} title={label} onClick={event => reveal(indicator, event.detail === 0)}>
        <Arrow size={16} aria-hidden="true"/>{indicator.count > 1 && <span>{indicator.count}</span>}
      </button>;
    })}
  </div>;
}

export function OfficeViewport({ children }: { children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const pointer = useRef<Pan>(undefined);
  const anchor = useRef<{ screen: Point; scene: Point }>(undefined);
  const pinching = useRef<{ scale: number; distance?: number }>(undefined);
  const [dimensions, setDimensions] = useState({ width: 0, sceneWidth: 0, height: 0, limit: 0 });
  const [requestedZoom, setRequestedZoom] = useState<number | "fit">();
  const [panning, setPanning] = useState(false);
  const { sceneWidth } = dimensions;
  const fitWidth = Math.min(1, dimensions.width / sceneWidth || 1);
  const fit = Math.min(fitWidth, dimensions.limit / dimensions.height || 1);
  // Fit the facade including its sign. On phones keep a full bay readable and allow panning.
  const initialScale = dimensions.width >= 620 ? fitWidth : Math.min(1, (dimensions.width || 310) / 310);
  const scale = requestedZoom === "fit" ? fit : requestedZoom ?? initialScale;
  const minimum = Math.min(.45, fit);
  const centerOffset = Math.max(0, (dimensions.width - sceneWidth * scale) / 2);

  useLayoutEffect(() => {
    const scroll = viewport.current!;
    const scene = world.current!;
    const measure = () => {
      const width = scroll.clientWidth;
      const sceneWidth = scene.offsetWidth;
      const height = scene.offsetHeight;
      const style = getComputedStyle(scroll);
      const limit = parseFloat(style.maxHeight) - parseFloat(style.paddingBottom);
      setDimensions(previous => previous.width === width && previous.sceneWidth === sceneWidth && previous.height === height && previous.limit === limit
        ? previous : { width, sceneWidth, height, limit });
    };
    measure();
    const size = new ResizeObserver(measure);
    size.observe(scroll);
    size.observe(scene);
    window.addEventListener("resize", measure);
    return () => {
      size.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useLayoutEffect(() => {
    const focus = anchor.current;
    const scroll = viewport.current;
    const scene = world.current;
    if (focus && scroll && scene) {
      const bounds = scene.getBoundingClientRect();
      scroll.scrollLeft += bounds.left + focus.scene.x * scale - focus.screen.x;
      scroll.scrollTop += bounds.top + focus.scene.y * scale - focus.screen.y;
      anchor.current = undefined;
    }
  }, [scale, dimensions]);

  useLayoutEffect(() => {
    const scroll = viewport.current!;
    const sign = scroll.querySelector<HTMLElement>("[data-office-billboard]");
    if (!sign || scale === 1) return;
    // Sticky offsets are computed before the transform, but scrollTop is in screen pixels.
    const align = () => sign.style.setProperty("--pan-offset", scroll.scrollTop * (1 / scale - 1) + "px");
    align();
    scroll.addEventListener("scroll", align);
    return () => {
      scroll.removeEventListener("scroll", align);
      sign.style.removeProperty("--pan-offset");
    };
  }, [scale]);

  const changeZoom = useCallback((requested?: number, point?: Point) => {
    const scroll = viewport.current;
    const scene = world.current;
    if (!scroll || !scene) return;
    const next = requested === undefined ? "fit" : Math.max(minimum, Math.min(2.5, requested));
    if (next === requestedZoom) return;
    const view = scroll.getBoundingClientRect();
    const screen = point ?? { x: view.left + scroll.clientWidth / 2, y: view.top + scroll.clientHeight / 2 };
    const bounds = scene.getBoundingClientRect();
    anchor.current = { screen, scene: { x: (screen.x - bounds.left) / scale, y: (screen.y - bounds.top) / scale } };
    setRequestedZoom(next);
  }, [minimum, requestedZoom, scale]);

  useEffect(() => {
    const node = viewport.current!;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      changeZoom(scale * Math.exp(-delta * .007), { x: event.clientX, y: event.clientY });
    };
    const startGesture = (event: Event) => {
      event.preventDefault();
      pinching.current = { scale };
    };
    const changeGesture = (event: Event) => {
      event.preventDefault();
      const { scale: ratio, clientX, clientY } = event as Gesture;
      if (pinching.current && Number.isFinite(ratio)) changeZoom(pinching.current.scale * ratio,
        clientX !== undefined && clientY !== undefined ? { x: clientX, y: clientY } : undefined);
    };
    const startTouch = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      const [a, b] = Array.from(event.touches);
      pinching.current = { scale, distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) };
    };
    const moveTouch = (event: TouchEvent) => {
      const pinch = pinching.current;
      if (event.touches.length !== 2 || !pinch?.distance) return;
      event.preventDefault();
      const [a, b] = Array.from(event.touches);
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      changeZoom(pinch.scale * distance / pinch.distance, { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });
    };
    const end = () => { pinching.current = undefined; };
    node.addEventListener("wheel", wheel, { passive: false });
    node.addEventListener("gesturestart", startGesture);
    node.addEventListener("gesturechange", changeGesture);
    node.addEventListener("gestureend", end);
    node.addEventListener("touchstart", startTouch, { passive: true });
    node.addEventListener("touchmove", moveTouch, { passive: false });
    node.addEventListener("touchend", end);
    node.addEventListener("touchcancel", end);
    return () => {
      node.removeEventListener("wheel", wheel);
      node.removeEventListener("gesturestart", startGesture);
      node.removeEventListener("gesturechange", changeGesture);
      node.removeEventListener("gestureend", end);
      node.removeEventListener("touchstart", startTouch);
      node.removeEventListener("touchmove", moveTouch);
      node.removeEventListener("touchend", end);
      node.removeEventListener("touchcancel", end);
    };
  }, [changeZoom, scale]);

  const step = (direction: 1 | -1) => changeZoom(scale * (direction === 1 ? 1.25 : .8));
  const stopPan = () => { pointer.current = undefined; setPanning(false); };
  const extent = dimensions.width ? { width: Math.max(dimensions.width, sceneWidth * scale), height: dimensions.height * scale } : undefined;

  return <div className={styles.frame} data-office-viewport data-panning={panning}>
    <div ref={viewport} className={styles.viewport} role="region" aria-label="Office canvas" tabIndex={0}
      onKeyDown={event => {
        if ((event.target as Element).closest("input,textarea,select,[contenteditable=true]") || event.ctrlKey || event.metaKey || event.altKey) return;
        if (!["+", "=", "-", "0"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "0") changeZoom();
        else step(event.key === "-" ? -1 : 1);
      }}
      onPointerDown={event => {
        if (event.pointerType === "touch" || event.button !== 0 || (event.target as Element).closest(interactive)) return;
        const node = event.currentTarget;
        if (node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight) return;
        pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop, active: false };
      }}
      onPointerMove={event => {
        const drag = pointer.current;
        if (!drag || drag.id !== event.pointerId) return;
        const x = event.clientX - drag.x;
        const y = event.clientY - drag.y;
        const node = event.currentTarget;
        if (!drag.active) {
          if (Math.hypot(x, y) < 4) return;
          drag.active = true;
          node.setPointerCapture(event.pointerId);
          setPanning(true);
        }
        node.scrollTo({ left: drag.left - x, top: drag.top - y, behavior: "instant" });
      }}
      onPointerUp={stopPan} onPointerCancel={stopPan} onLostPointerCapture={stopPan}
      onPointerLeave={() => { if (!pointer.current?.active) stopPan(); }}>
      <div className={styles.extent} style={extent}>
        <div ref={world} className={styles.world} style={dimensions.width
          ? { width: dimensions.width, marginLeft: centerOffset, transform: `scale(${scale})` } : undefined}>
          {children}
        </div>
      </div>
    </div>
    <div className={styles.controls} role="group" aria-label="Office zoom">
      <button type="button" aria-label="Zoom out on the office canvas" title="Zoom out" disabled={scale <= minimum}
        onClick={() => step(-1)}><Minus size={16} aria-hidden="true"/></button>
      <button type="button" aria-label="Fit office canvas to window" title="Fit to window" onClick={() => changeZoom()}>
        {Math.round(scale * 100)}%
      </button>
      <button type="button" aria-label="Zoom in on the office canvas" title="Zoom in" disabled={scale >= 2.5}
        onClick={() => step(1)}><Plus size={16} aria-hidden="true"/></button>
    </div>
    <DashboardEdges world={world} viewport={viewport}/>
  </div>;
}
