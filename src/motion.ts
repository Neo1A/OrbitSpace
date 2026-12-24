import {
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { dragOffset, shouldDismiss, spring } from "./physics";

export const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
function subscribe(change: () => void) {
  reducedMotion.addEventListener("change", change);
  return () => reducedMotion.removeEventListener("change", change);
}
export function useReducedMotion() {
  return useSyncExternalStore(subscribe, () => reducedMotion.matches);
}

export function usePopover(
  open: boolean,
  trigger: RefObject<HTMLElement | null>,
) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || !trigger.current || !ref.current) return;
    const anchor = trigger.current,
      panel = ref.current;
    function place() {
      const box = anchor.getBoundingClientRect();
      const center = box.left + box.width / 2;
      const left = Math.max(
        12,
        Math.min(innerWidth - panel.offsetWidth - 12, center - 36),
      );
      const below = box.bottom + 12 + panel.offsetHeight <= innerHeight - 12;
      const top = below ? box.bottom + 12 : box.top - panel.offsetHeight - 12;
      panel.style.left = left + "px";
      panel.style.top = Math.max(12, top) + "px";
      panel.style.transformOrigin =
        center - left + "px " + (below ? "top" : "bottom");
    }
    place();
    window.addEventListener("resize", place);
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open, trigger]);
  return ref;
}

export function useDrawer(open: boolean, dismiss: () => void) {
  const panel = useRef<HTMLElement>(null),
    shade = useRef<HTMLDivElement>(null),
    handle = useRef<HTMLDivElement>(null);
  const move = useRef<(open: boolean) => void>(() => {});
  useLayoutEffect(() => {
    const drawer = panel.current!,
      backdrop = shade.current!,
      grip = handle.current!;
    const travel = drawer.offsetWidth + 24;
    let x = travel,
      target = travel,
      velocity = 0,
      frame = 0,
      lastTime = 0;
    let pointer: number | null = null,
      origin = 0,
      downAt = 0,
      downTime = 0,
      dragging = false;
    function draw() {
      drawer.style.transform = "translate3d(" + x + "px,0,0)";
      drawer.style.visibility =
        x >= travel && target === travel ? "hidden" : "visible";
      backdrop.style.opacity = String(Math.min(1, Math.max(0, 1 - x / travel)));
    }
    function stop() {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    function step(time: number) {
      const dt = Math.max(0, time - lastTime) / 1000;
      lastTime = time;
      ({ x, velocity } = spring(x, velocity, target, dt));
      if (
        reducedMotion.matches ||
        (Math.abs(x - target) < 0.35 && Math.abs(velocity) < 10)
      ) {
        x = target;
        velocity = 0;
        stop();
      } else frame = requestAnimationFrame(step);
      draw();
    }
    function settle(to: number) {
      stop();
      target = to;
      lastTime = performance.now();
      step(lastTime);
    }
    function release() {
      const id = pointer;
      pointer = null;
      delete grip.dataset.dragging;
      if (id !== null && grip.hasPointerCapture(id))
        grip.releasePointerCapture(id);
    }
    function start(e: PointerEvent) {
      if (
        pointer !== null ||
        !e.isPrimary ||
        e.button !== 0 ||
        (e.target as Element).closest("button")
      )
        return;
      grip.setPointerCapture(e.pointerId);
      pointer = e.pointerId;
      downAt = e.clientX;
      downTime = e.timeStamp;
      dragging = false;
    }
    function drag(e: PointerEvent) {
      if (e.pointerId !== pointer) return;
      if (!dragging) {
        if (Math.abs(e.clientX - downAt) < 5) return;
        stop();
        dragging = true;
        grip.dataset.dragging = "true";
        origin = x - downAt;
        lastTime = downTime;
        velocity = 0;
      }
      const next = dragOffset(origin + e.clientX, travel);
      const dt = e.timeStamp - lastTime;
      if (dt > 0) {
        // Low-pass the last ~30ms of movement, independently of pointer rate.
        const weight = 1 - Math.exp(-dt / 30);
        velocity += weight * (((next - x) * 1000) / dt - velocity);
      }
      x = next;
      lastTime = e.timeStamp;
      draw();
    }
    function end(e: PointerEvent) {
      if (e.pointerId !== pointer) return;
      release();
      if (!dragging) return;
      velocity =
        Math.max(-1800, Math.min(1800, velocity)) *
        Math.exp(-Math.max(0, e.timeStamp - lastTime) / 55);
      if (e.type === "pointerup" && shouldDismiss(x, velocity, travel))
        dismiss();
      else settle(0);
    }
    move.current = (show) => {
      release();
      settle(show ? 0 : travel);
    };
    grip.addEventListener("pointerdown", start);
    grip.addEventListener("pointermove", drag);
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
    grip.addEventListener("lostpointercapture", end);
    return () => {
      stop();
      release();
      grip.removeEventListener("pointerdown", start);
      grip.removeEventListener("pointermove", drag);
      grip.removeEventListener("pointerup", end);
      grip.removeEventListener("pointercancel", end);
      grip.removeEventListener("lostpointercapture", end);
    };
  }, [dismiss]);
  useLayoutEffect(() => move.current(open), [open, dismiss]);
  return { panel, shade, handle };
}

// Measure before committing a sorted page. Rows outside the visible area
// never need a compositor layer, even when the directory has millions of files.
export function useSortMotion(
  area: RefObject<HTMLDivElement | null>,
  data: object | undefined,
) {
  const before = useRef<Map<string, number> | null>(null);
  const active = useRef<Animation[]>([]);
  function stop() {
    active.current.forEach((a) => a.cancel());
    active.current = [];
  }
  function measure() {
    const el = area.current;
    if (!el || reducedMotion.matches) return;
    const bounds = el.getBoundingClientRect();
    const entries = new Map<string, number>();
    for (const row of el.querySelectorAll("tbody tr")) {
      const r = row.getBoundingClientRect();
      if (r.bottom >= bounds.top && r.top <= bounds.bottom)
        entries.set(row.id, r.top);
    }
    stop();
    before.current = entries;
  }
  useLayoutEffect(() => {
    const entries = before.current;
    before.current = null;
    const el = area.current;
    if (!entries?.size || !el || reducedMotion.matches) return;
    const bounds = el.getBoundingClientRect();
    let rank = 0;
    for (const row of el.querySelectorAll("tbody tr")) {
      const r = row.getBoundingClientRect();
      if (r.bottom < bounds.top || r.top > bounds.bottom) continue;
      const prior = entries.get(row.id);
      const y = prior === undefined ? 6 : prior - r.top;
      if (Math.abs(y) < 1) continue;
      const motion = row.animate(
        [
          {
            transform: "translate3d(0," + y + "px,0)",
            opacity: prior === undefined ? 0.08 : 0.73,
          },
          { transform: "none", opacity: 1 },
        ],
        {
          duration: 275,
          delay: Math.min(rank++, 8) * 12,
          easing: "cubic-bezier(.19,.78,.25,1)",
          fill: "backwards",
        },
      );
      active.current.push(motion);
    }
    reducedMotion.addEventListener("change", stop);
    return () => {
      reducedMotion.removeEventListener("change", stop);
      stop();
    };
  }, [data, area]);
  return measure;
}
