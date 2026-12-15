import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ActivitySource, ActivityState } from "@/lib/activity";
import { useOfficePresence } from "./office-presence";
import type { BreakActivity } from "./office-breaks";

export type SceneMember = {
  definitionId: string;
  conversationId?: string;
  name: string;
  state: ActivityState | "idle";
  appearance?: string;
  session?: { source: ActivitySource; project: string; parent?: string };
  lead?: boolean;
  goalActive?: boolean;
  voiceActive?: boolean;
  questionPending?: boolean;
  selectable?: boolean;
  model?: string;
  signal?: { key: string; kind: "talk" | "listen" | "send" | "receive" | "channel"; label: string; open: () => void };
  mail?: { count: number; open?: () => void };
  incoming?: { id: string; monitor: boolean; warning: boolean; returning: boolean };
  visiting?: string;
  activity?: BreakActivity;
  helper?: { parent: string; open: () => void };
};

type Point = { x: number; y: number };
type DeskLane = {
  exit?: Point;
  floor: Point;
};
type SpotPosition = {
  point: Point;
  size: number;
  visiting?: string;
  activity?: string;
  lane?: DeskLane;
};
type Leg = {
  point: Point;
  pose: "seated" | "standing" | "walking";
  lane?: DeskLane;
  counter?: "take" | "return";
  duration?: number;
  gate?: "opening" | "approaching" | "crossing" | "closing";
};
// If the destination changes mid-step, finish clearing the current desk
// before heading for the new destination, even if its owner is already idle.
const activeLanes = new WeakMap<Element, DeskLane>();
export type DoorTurn = { ready: Promise<void>; release: () => void };

export type Journey = {
  member: SceneMember;
  carrying: boolean;
  kind: "enter" | "exit" | "move";
  origin: Point;
  legs: Leg[];
};

function roomOrigin(room: HTMLDivElement): Point {
  const bounds = room.getBoundingClientRect();
  return { x: bounds.left + room.clientLeft, y: bounds.top + room.clientTop };
}

// Ground points further down the floor paint in front. Keep subpixel
// precision for the moments when two characters cross.
function floorDepth(y: number) {
  return 8 + Math.round(y * 8);
}

function measureSpots(room: HTMLDivElement, origin: Point, aisleX: number) {
  const spots = new Map<string, SpotPosition>();
  const depths: [HTMLElement | SVGElement, string, number][] = [];
  const desks = room.querySelector<HTMLElement>("[data-office-desks]")!;
  const halfGap = parseFloat(getComputedStyle(desks).columnGap) / 2;
  desks.querySelectorAll<HTMLElement>("[data-station-owner]").forEach(station => {
    const desk = station.querySelector("[data-office-workstation]")?.getBoundingClientRect();
    if (desk) depths.push([station, "--workstation-depth", desk.bottom - origin.y]);
  });
  const counter = room.querySelector<SVGPathElement>("[data-coffee-outlet]")!.ownerSVGElement!;
  depths.push([counter, "--counter-depth", counter.getBoundingClientRect().bottom - origin.y]);
  room.querySelectorAll<HTMLElement>("[data-office-agent]").forEach(spot => {
    const sprite = spot.querySelector(":scope > [data-office-sprite], :scope > [data-office-workstation] [data-office-sprite]")
      ?.firstElementChild?.getBoundingClientRect();
    if (!sprite) return;
    const point = { x: sprite.left + sprite.width / 2 - origin.x, y: sprite.bottom - origin.y };
    depths.push([spot, "--character-depth", point.y]);
    const slot = spot.closest("[data-station-owner]")?.getBoundingClientRect();
    let lane: DeskLane | undefined;
    if (slot) {
      // Visitors stand in the gap beside the desk. Only the person in the
      // chair has to step sideways behind the tabletop to reach that gap.
      const desk = spot.querySelector("[data-office-workstation]")?.getBoundingClientRect();
      const x = !desk ? point.x : point.x < aisleX
        ? slot.right - origin.x + halfGap : slot.left - origin.x - halfGap;
      lane = {
        exit: desk ? { x, y: Math.min(point.y - 7, desk.bottom - origin.y - sprite.width * .32) } : undefined,
        floor: { x, y: slot.bottom - origin.y + 4 },
      };
    }
    spots.set(spot.dataset.officeAgent!, {
      point, size: sprite.width, visiting: spot.dataset.visiting, activity: spot.dataset.break, lane,
    });
  });
  for (const [element, property, y] of depths) element.style.setProperty(property, String(floorDepth(y)));
  return spots;
}

function planJourney(member: SceneMember, before: SpotPosition | undefined, after: SpotPosition | undefined,
  aisleX: number, door: Point, counter: Point, interrupted?: SpotPosition): Journey {
  const size = interrupted?.size ?? before?.size ?? after!.size;
  const origin = interrupted?.point ?? before?.point ?? door;
  const outside = { x: door.x, y: door.y + size * .82 };
  const legs: Leg[] = [];
  const departure = interrupted ?? before;
  const lane = departure?.lane;
  if (!interrupted && !before) {
    legs.push(
      { point: door, pose: "standing", gate: "opening", duration: 340 },
      { point: outside, pose: "walking", gate: "crossing", duration: 380 },
    );
  } else if (lane) {
    if (lane.exit) {
      if (!interrupted) legs.push(
        { point: origin, pose: "seated", lane, duration: 85 },
        { point: { x: origin.x, y: lane.exit.y }, pose: "standing", lane, duration: 140 },
      );
      legs.push({ point: lane.exit, pose: "walking", lane });
    }
    legs.push({ point: lane.floor, pose: "walking", lane: { floor: lane.floor } });
  } else if (!interrupted) {
    legs.push({ point: origin, pose: "standing", duration: 140 });
  }
  const carrying = departure?.activity === "coffee";
  const changingCup = carrying !== (after?.activity === "coffee");
  // Anchors are the bottom of the sprite. Its soles are a little higher.
  const machine = { x: counter.x, y: counter.y + size * .15 };
  // CSS grid edges and the animated sprite may round to adjacent pixels.
  const onCoffeeSide = (point: Point) => (point.x - aisleX) * Math.sign(machine.x - aisleX) > 1;
  const lastPoint = () => legs.at(-1)?.point ?? origin;
  const toAisle = () => legs.push({ point: { x: aisleX, y: lastPoint().y }, pose: "walking" });
  if (changingCup) {
    // Both picking a mug up and putting it down happen at the machine.
    // A reroute uses the cup actually in the traveler's hand at that moment.
    if (!onCoffeeSide(lastPoint()) || !before) toAisle();
    legs.push(
      { point: machine, pose: "walking" },
      { point: machine, pose: "standing", duration: 340, counter: carrying ? "return" : "take" },
      { point: machine, pose: "standing", duration: 230 },
    );
  }
  const last = lastPoint();
  // Stop one body length short of the sill if another person is crossing it.
  const approach = { x: aisleX, y: Math.min(last.y, outside.y + size) };
  const entry = after?.lane?.floor ?? after?.point ?? approach;
  // Neighbours can meet in front of their desks without doubling back
  // through the central aisle. Use the aisle to change rows or reach the door.
  const acrossRow = lane && after?.lane && Math.abs(entry.y - last.y) < 1;
  const sameSide = onCoffeeSide(last) && after?.activity;
  if (!acrossRow && !sameSide && !(changingCup && !carrying)) {
    toAisle();
    legs.push({ point: { x: aisleX, y: entry.y }, pose: "walking" });
  }
  if (!after) {
    legs.push(
      { point: outside, pose: "walking", gate: "approaching", duration: Math.max(340, Math.hypot(aisleX - door.x, approach.y - outside.y) * 5) },
      { point: door, pose: "walking", gate: "crossing", duration: 380 },
      { point: door, pose: "standing", gate: "closing", duration: 340 },
    );
  } else {
    legs.push({ point: entry, pose: "walking" });
    const lane = after.lane;
    if (lane) {
      legs.push({ point: lane.exit ?? after.point, pose: "walking", lane: { floor: lane.floor } });
      if (lane.exit) legs.push({ point: { x: after.point.x, y: lane.exit.y }, pose: "walking", lane });
    }
    legs.push({ point: after.point, pose: "standing", lane, duration: 150 });
  }
  // Treat the cabinet as solid, including on strolls and interrupted trips.
  // Cross its front edge in the aisle on either mirrored room layout.
  const corner = { x: aisleX, y: machine.y };
  const route: Leg[] = [];
  let previous = origin;
  for (const leg of legs) {
    const fromBack = previous.y < corner.y;
    const toBack = leg.point.y < corner.y;
    if (fromBack !== toBack && onCoffeeSide(fromBack ? leg.point : previous)) {
      route.push({ point: corner, pose: "walking" });
    }
    route.push(leg);
    previous = leg.point;
  }
  return { member, origin, carrying, kind: !after ? "exit" : !before ? "enter" : "move", legs: route };
}

function positionTransform({ x, y }: Point) {
  return `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) translate(-50%, -100%)`;
}

export function useTraveler(journey: Journey, reserveDoor: () => DoorTurn, onFinish: (journey: Journey) => void) {
  const element = useRef<HTMLDivElement>(null);
  const { origin, legs, kind } = journey;
  const [pose, setPose] = useState(legs[0].pose);
  const [carrying, setCarrying] = useState(journey.carrying);
  const [direction, setDirection] = useState<"left" | "right">("right");

  useLayoutEffect(() => {
    const node = element.current;
    if (!node) return;
    node.style.zIndex = String(floorDepth(origin.y));
    let animation: Animation | undefined;
    let canceled = false;
    let turn: DoorTurn | undefined;

    const station = kind === "exit" ? node.closest("[data-office-scene]")?.querySelector<HTMLElement>(
      '[data-station-owner="' + CSS.escape(journey.member.definitionId) + '"]') : undefined;

    async function walk(traveler: HTMLDivElement) {
      let position = origin;
      setCarrying(journey.carrying);
      const move = async (target: Point, duration: number, inside: boolean) => {
        // Animate depth on the same timeline as position, including when two
        // travelers cross. Inside the doorway, stay behind its panels.
        const zIndex = inside ? 1 : floorDepth(target.y);
        animation = traveler.animate(
          [
            { transform: positionTransform(position), zIndex: inside ? 1 : floorDepth(position.y) },
            { transform: positionTransform(target), zIndex },
          ],
          { duration, easing: "linear", fill: "forwards" },
        );
        await animation.finished;
        traveler.style.transform = positionTransform(target);
        traveler.style.zIndex = String(zIndex);
        animation.cancel();
        position = target;
      };
      try {
        for (const leg of legs) {
          if (canceled) return;
          const dx = leg.point.x - position.x;
          const distance = Math.hypot(dx, leg.point.y - position.y);
          if (distance < 2 && leg.duration === undefined) continue;
          if (leg.gate === "opening" || leg.gate === "approaching") {
            setPose("standing");
            traveler.toggleAttribute("data-queued", kind === "enter");
            turn = reserveDoor();
            await turn.ready;
            if (canceled) return;
          }
          // Pack up only when the owner has reached the open door.
          if (leg.gate === "crossing") station?.setAttribute("data-packing", "");
          traveler.removeAttribute("data-queued");
          traveler.toggleAttribute("data-door-open", !!leg.gate && leg.gate !== "closing");
          const inside = leg.gate === "opening" || leg.gate === "closing";
          traveler.toggleAttribute("data-inside", inside);
          if (leg.lane) activeLanes.set(traveler, leg.lane);
          else activeLanes.delete(traveler);
          traveler.toggleAttribute("data-receding", kind === "exit" && (leg.gate === "closing" ||
            (leg.pose === "walking" && leg.point.y < position.y - 2 && !leg.lane?.exit)));
          if (Math.abs(dx) > 2) setDirection(dx < 0 ? "left" : "right");
          setPose(leg.pose);
          await move(leg.point, leg.duration ?? Math.min(1500, Math.max(100, distance * 5)), inside);
          if (leg.counter && !canceled) setCarrying(leg.counter === "take");
          if (turn && !leg.gate) {
            turn.release();
            turn = undefined;
          }
        }
      } catch (error) {
        if (!canceled) console.warn("Office walk interrupted", error);
      } finally {
        turn?.release();
      }
      if (!canceled) onFinish(journey);
    }

    void walk(node);
    return () => {
      canceled = true;
      activeLanes.delete(node);
      animation?.cancel();
      turn?.release();
      station?.removeAttribute("data-packing");
      node.removeAttribute("data-receding");
      node.removeAttribute("data-door-open");
      node.removeAttribute("data-inside");
      node.removeAttribute("data-queued");
    };
  }, [journey, origin, legs, kind, onFinish, reserveDoor]);

  return { element, pose, direction, carrying, transform: positionTransform(origin) };
}

const memberKey = (member: SceneMember) => member.definitionId;

export function useOfficeMotion(members: SceneMember[], enterOnMount: boolean, helpersReady: boolean, onEmpty?: () => void) {
  const room = useRef<HTMLDivElement>(null);
  const aisle = useRef<HTMLDivElement>(null);
  const focusedMember = useRef<string | undefined>(undefined);
  const positions = useRef(new Map<string, SpotPosition>());
  const initialized = useRef(enterOnMount);
  const knownHelpers = useRef(enterOnMount);
  const doorAvailable = useRef(Promise.resolve());
  const [journeys, setJourneys] = useState<Journey[]>([]);
  const { visible, ids, dismiss } = useOfficePresence(members, memberKey);
  const byId = new Map(visible.map(member => [
    member.definitionId,
    ids.has(member.definitionId) ? member : { ...member, selectable: false, signal: undefined, visiting: undefined, mail: undefined, incoming: undefined },
  ]));

  // A traveler releases the door after clearing it, even when interrupted.
  // This also keeps an inactive tab from resuming several crossings at once.
  const reserveDoor = useCallback((): DoorTurn => {
    const ready = doorAvailable.current;
    let release!: () => void;
    const finished = new Promise<void>(resolve => { release = resolve; });
    doorAvailable.current = ready.then(() => finished);
    return { ready, release };
  }, []);

  const finishJourney = useCallback((completed: Journey) => {
    setJourneys(current => current.filter(journey => journey !== completed));
    if (completed.kind === "exit") dismiss(completed.member.definitionId);
  }, [dismiss]);

  useLayoutEffect(() => {
    if (!room.current || !aisle.current) return;
    if (!visible.length && onEmpty) { onEmpty(); return; }
    const node = room.current;
    const origin = roomOrigin(node);
    const aisleX = aisle.current.getBoundingClientRect().left - origin.x;
    const doorBounds = node.querySelector<HTMLElement>("[data-office-door]")!.getBoundingClientRect();
    const door = { x: doorBounds.left + doorBounds.width / 2 - origin.x, y: doorBounds.bottom - origin.y - 3 };
    const outlet = node.querySelector<SVGPathElement>("[data-coffee-outlet]")!;
    const spout = outlet.getBoundingClientRect();
    const counter = { x: spout.left + spout.width / 2 - origin.x, y: outlet.ownerSVGElement!.getBoundingClientRect().bottom - origin.y };
    const previous = positions.current;
    const next = measureSpots(node, origin, aisleX);
    for (const id of next.keys()) if (!ids.has(id)) next.delete(id);
    positions.current = next;
    if (focusedMember.current && document.activeElement === document.body) {
      const spot = Array.from(node.querySelectorAll<HTMLElement>("[data-office-agent]"))
        .find(button => button.dataset.officeAgent === focusedMember.current);
      (spot?.matches("button") ? spot : spot?.querySelector("button"))?.focus({ preventScroll: true });
    }
    // Hydrating the dashboard is not an arrival. The activity feed can arrive later.
    const arrivals = initialized.current;
    const helperArrivals = knownHelpers.current;
    initialized.current = true;
    knownHelpers.current ||= helpersReady;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      for (const member of visible) if (!ids.has(member.definitionId)) dismiss(member.definitionId);
      return;
    }

    const travelers = new Map(Array.from(node.querySelectorAll<HTMLElement>("[data-office-traveler]"), el => [el.dataset.officeTraveler, el]));
    const changes: Journey[] = [];
    for (const member of visible) {
      const id = member.definitionId;
      const before = previous.get(id);
      const after = next.get(id);
      if (!before && !after) continue;
      const moving = travelers.get(id);
      if (!before && !moving && !(member.helper ? helperArrivals : arrivals)) continue;
      if (before && after) {
        const shifted = Math.hypot(before.point.x - after.point.x, before.point.y - after.point.y) > 5;
        if (before.visiting === after.visiting && before.activity === after.activity && !!before.lane === !!after.lane &&
          (!(moving || after.visiting) || !shifted)) continue;
      }
      if (moving?.hasAttribute("data-queued")) {
        if (after) changes.push(planJourney(member, undefined, after, aisleX, door, counter));
        else dismiss(id);
        continue;
      }
      const rect = moving?.getBoundingClientRect();
      const current = moving && rect
        ? { point: { x: rect.left + rect.width / 2 - origin.x, y: rect.bottom - origin.y }, size: rect.width,
          lane: activeLanes.get(moving), activity: moving.hasAttribute("data-cup") ? "coffee" : undefined } : undefined;
      changes.push(planJourney(member, before, after, aisleX, door, counter, current));
    }
    const redirected = new Set(changes.map(change => change.member.definitionId));
    setJourneys(current => {
      const retained = current.filter(journey => byId.has(journey.member.definitionId) && !redirected.has(journey.member.definitionId));
      return changes.length || retained.length !== current.length ? [...retained, ...changes] : current;
    });
  }, [members, helpersReady, visible.length, onEmpty, dismiss]);

  useLayoutEffect(() => {
    if (!room.current || !aisle.current) return;
    const node = room.current;
    const marker = aisle.current;
    const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const stopWalking = () => {
      node.querySelectorAll<HTMLElement>('[data-journey="exit"]').forEach(el => dismiss(el.dataset.officeTraveler!));
      setJourneys(current => current.length ? [] : current);
    };
    const preferenceChanged = () => {
      if (motionPreference.matches) stopWalking();
    };
    let width = node.clientWidth;
    const observer = new ResizeObserver(() => {
      if (node.clientWidth === width) return;
      width = node.clientWidth;
      const origin = roomOrigin(node);
      const next = measureSpots(node, origin, marker.getBoundingClientRect().left - origin.x);
      for (const id of next.keys()) if (!positions.current.has(id)) next.delete(id);
      positions.current = next;
      stopWalking();
    });
    observer.observe(node);
    motionPreference.addEventListener("change", preferenceChanged);
    return () => {
      observer.disconnect();
      motionPreference.removeEventListener("change", preferenceChanged);
    };
  }, [dismiss]);

  return { room, aisle, focusedMember, visible, ids, byId, journeys, reserveDoor, finishJourney };
}
