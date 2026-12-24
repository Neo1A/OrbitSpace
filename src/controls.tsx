import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Check,
  Minus,
  Copy,
  X,
  RefreshCw,
  ScanLine,
  Square,
} from "lucide-react";
import { reducedMotion } from "./motion";
import type { T } from "./ui";

import { scrubBox, type Box } from "./physics";
function segmentStyle({ left, right }: Box) {
  const scale = Math.max(1, right - left) / 32;
  return {
    transform: "translate3d(" + left + "px,0,0) scaleX(" + scale + ")",
    borderRadius: 14 / scale + "px / 14px",
  };
}
function glide(pill: HTMLElement, slot: HTMLElement, animate: boolean) {
  const group = pill.parentElement!;
  const from = pill.getBoundingClientRect(),
    groupLeft = group.getBoundingClientRect().left;
  const start = { left: from.left - groupLeft, right: from.right - groupLeft };
  const end = {
    left: slot.offsetLeft,
    right: slot.offsetLeft + slot.offsetWidth,
  };
  const change = end.left - start.left;
  pill.getAnimations().forEach((a) => a.cancel());
  Object.assign(pill.style, segmentStyle(end));
  if (
    !animate ||
    !from.width ||
    reducedMotion.matches ||
    (Math.abs(change) < 1 && Math.abs(end.right - start.right) < 1)
  )
    return;
  // The front edge leads. Limit the stretch so the selection never spans three labels.
  const middle = (a: number, b: number) => a + (b - a) * 0.63;
  const stretch = Math.min(18, Math.abs(change) * 0.24);
  const lead = {
    left: middle(start.left, end.left) - stretch,
    right: middle(start.right, end.right) + stretch,
  };
  const overshoot = Math.sign(change) * 1.75;
  const past = { left: end.left + overshoot, right: end.right + overshoot };
  pill.animate(
    [
      {
        ...segmentStyle(start),
        offset: 0,
        easing: "cubic-bezier(.3,0,.52,.4)",
      },
      {
        ...segmentStyle(lead),
        offset: 0.36,
        easing: "cubic-bezier(.22,.65,.45,1)",
      },
      { ...segmentStyle(past), offset: 0.73, easing: "ease-out" },
      { ...segmentStyle(end), offset: 1 },
    ],
    { duration: 320 },
  );
}

type Scrub = {
  id: number;
  start: number;
  left: number;
  track: Box[];
  dragged: boolean;
  index: number;
};
export function Switch({
  name,
  labels,
  value,
  change,
  disabled = false,
}: {
  name: string;
  labels: string[];
  value: number;
  change: (i: number) => void;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef(value);
  const gesture = useRef<Scrub | null>(null);
  const skipClick = useRef(false);
  function controls() {
    const el = ref.current!;
    const pill = el.firstElementChild as HTMLElement;
    const buttons = Array.from(el.querySelectorAll("button"));
    return { el, pill, buttons };
  }
  useLayoutEffect(() => {
    const { el, pill, buttons } = controls();
    const selected = buttons[value];
    gesture.current = null;
    delete el.dataset.scrubbing;
    glide(pill, selected, previous.current !== value);
    previous.current = value;
    let x = selected.offsetLeft,
      w = selected.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (x === selected.offsetLeft && w === selected.offsetWidth) return;
      x = selected.offsetLeft;
      w = selected.offsetWidth;
      glide(pill, selected, false);
    });
    const stop = () => glide(pill, selected, false);
    observer.observe(el);
    observer.observe(selected);
    reducedMotion.addEventListener("change", stop);
    return () => {
      observer.disconnect();
      reducedMotion.removeEventListener("change", stop);
    };
  }, [value, labels.join("|"), disabled]);
  function choose(i: number) {
    if (disabled) return;
    if (i !== value) change(i);
    const { buttons } = controls();
    buttons[i].focus({ preventScroll: true });
  }
  function begin(e: ReactPointerEvent<HTMLDivElement>) {
    if (disabled || !e.isPrimary || e.button !== 0) return;
    skipClick.current = false;
    const { el, buttons } = controls();
    const button = (e.target as Element).closest("button");
    if (!button) return;
    button.setPointerCapture(e.pointerId);
    const track = buttons.map((b) => ({
      left: b.offsetLeft,
      right: b.offsetLeft + b.offsetWidth,
    }));
    gesture.current = {
      id: e.pointerId,
      start: e.clientX,
      left: el.getBoundingClientRect().left,
      track,
      dragged: false,
      index: value,
    };
  }
  function scrub(e: ReactPointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId || disabled) return;
    if (!g.dragged && Math.abs(e.clientX - g.start) < 5) return;
    const el = ref.current!,
      pill = el.firstElementChild as HTMLElement;
    if (!g.dragged) {
      g.dragged = true;
      el.dataset.scrubbing = "true";
      pill.getAnimations().forEach((a) => a.cancel());
    }
    const x = e.clientX - g.left;
    const i = g.track.findIndex((b) => x < b.right);
    g.index = i < 0 ? g.track.length - 1 : i;
    const live = reducedMotion.matches
      ? g.track[g.index]
      : scrubBox(g.track, x);
    Object.assign(pill.style, segmentStyle(live));
  }
  function end(e: ReactPointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    gesture.current = null;
    if (!g.dragged) return;
    const { el, pill, buttons } = controls();
    delete el.dataset.scrubbing;
    skipClick.current = true;
    const next = e.type === "pointerup" ? g.index : value;
    if (next !== value) choose(next);
    else glide(pill, buttons[value], true);
  }
  return (
    <div
      className="worm-seg compact"
      ref={ref}
      role="group"
      aria-label={name}
      onPointerDown={begin}
      onPointerMove={scrub}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={(e) => {
        if (
          disabled ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)
        )
          return;
        e.preventDefault();
        e.stopPropagation();
        choose(
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? labels.length - 1
              : (value + (e.key === "ArrowRight" ? 1 : -1) + labels.length) %
                labels.length,
        );
      }}
    >
      <div className="worm-pill" aria-hidden="true" />
      {labels.map((label, i) => (
        <button
          type="button"
          key={i}
          disabled={disabled}
          tabIndex={value === i ? 0 : -1}
          aria-pressed={value === i}
          className={value === i ? "active" : ""}
          onClick={(e) => {
            if (skipClick.current && e.detail > 0) {
              skipClick.current = false;
              return;
            }
            if (i !== value) change(i);
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function Daylight({
  dark,
  change,
  t,
}: {
  dark: boolean;
  change: (dark: boolean) => void;
  t: T;
}) {
  return (
    <button
      className="theme-toggle"
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label={t("深色模式", "Dark appearance")}
      title={
        dark
          ? t("切换到浅色", "Switch to light")
          : t("切换到深色", "Switch to dark")
      }
      onClick={() => change(!dark)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          e.stopPropagation();
          change(e.key === "ArrowRight");
        }
      }}
    >
      <span className="sky" aria-hidden="true">
        <span className="night-stars">
          <i />
          <i />
          <i />
        </span>
        <span className="day-cloud" />
        <span className="day-orb" />
      </span>
    </button>
  );
}

export function RefreshDrives({
  refresh,
  refreshing,
  success,
  t,
}: {
  refresh: () => void;
  refreshing: boolean;
  success: number;
  t: T;
}) {
  const [complete, setComplete] = useState(false);
  useLayoutEffect(() => {
    if (!success) return;
    setComplete(true);
    const timer = setTimeout(() => setComplete(false), 1250);
    return () => clearTimeout(timer);
  }, [success]);
  const label = t("刷新磁盘", "Refresh drives");
  return (
    <button
      className="brand-ver"
      type="button"
      aria-label={label}
      title={complete ? t("已更新磁盘信息", "Drives refreshed") : label}
      disabled={refreshing}
      aria-busy={refreshing}
      onClick={() => {
        setComplete(false);
        refresh();
      }}
    >
      {complete && !refreshing ? (
        <Check className="drive-confirm" size={16} />
      ) : (
        <RefreshCw size={14} />
      )}
    </button>
  );
}

export function ScanButton({
  busy,
  waiting,
  disabled,
  t,
}: {
  busy: boolean;
  waiting: boolean;
  disabled: boolean;
  t: T;
}) {
  const label = waiting
    ? t("取消中", "Stopping")
    : busy
      ? t("取消扫描", "Cancel")
      : t("开始扫描", "Scan");
  return (
    <button
      className={
        "scan-btn" + (waiting ? " is-canceling" : busy ? " is-scanning" : "")
      }
      disabled={disabled}
      onPointerDown={(e) => {
        const b = e.currentTarget;
        const r = b.getBoundingClientRect();
        b.style.setProperty("--press-x", e.clientX - r.left + "px");
        b.style.setProperty("--press-y", e.clientY - r.top + "px");
        if (!reducedMotion.matches) {
          const wave = b.querySelector(".press-wave")!;
          wave.getAnimations().forEach((a) => a.cancel());
          wave.animate(
            [
              { transform: "scale(.03)", opacity: 0.3 },
              { transform: "scale(1)", opacity: 0 },
            ],
            { duration: 460, easing: "cubic-bezier(.1,.6,.25,1)" },
          );
        }
      }}
    >
      <span className="press-wave" aria-hidden="true" />
      <span
        className="scan-label"
        key={waiting ? "stopping" : busy ? "busy" : "ready"}
      >
        {busy ? (
          <Square size={12} fill="currentColor" />
        ) : (
          <ScanLine size={15} />
        )}
        {label}
      </span>
    </button>
  );
}

export function WindowControls({ t }: { t: T }) {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    const sync = () => {
      void win.isMaximized().then(setMaximized);
    };
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);
  if (!isTauri()) return null;
  const win = getCurrentWindow();
  const minimize = t("最小化", "Minimize");
  const resize = maximized
    ? t("还原窗口", "Restore window")
    : t("最大化", "Maximize");
  const close = t("关闭窗口", "Close window");
  return (
    <div
      className="window-controls"
      role="group"
      aria-label={t("窗口控制", "Window controls")}
      data-tauri-drag-region=""
    >
      <button
        type="button"
        aria-label={minimize}
        title={minimize}
        onClick={() => win.minimize()}
      >
        <Minus size={16} />
      </button>
      <button
        type="button"
        aria-label={resize}
        title={resize}
        onClick={() => win.toggleMaximize()}
      >
        {maximized ? <Copy size={14} /> : <Square size={13} />}
      </button>
      <button
        type="button"
        className="win-close"
        aria-label={close}
        title={close}
        onClick={() => win.close()}
      >
        <X size={16} />
      </button>
    </div>
  );
}
