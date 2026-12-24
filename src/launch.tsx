import {
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type RefObject,
} from "react";
import { reducedMotion } from "./motion";

// Same geometry as the Windows app icon, at both ends of the flight.
export function OrbitMark() {
  return (
    <svg viewBox="0 0 128 128" fill="none" aria-hidden="true">
      <rect width="128" height="128" rx="30" fill="#2051de" />
      <circle cx="64" cy="64" r="39" stroke="white" strokeWidth="10" />
      <circle cx="64" cy="64" r="13" fill="white" />
      <circle className="satellite" cx="92" cy="37" r="12" fill="#45ead5" />
    </svg>
  );
}

const duration = 1060;
export function Launch({
  target,
  finish,
}: {
  target: RefObject<HTMLElement | null>;
  finish: () => void;
}) {
  const origin = useRef<HTMLDivElement>(null);
  const tile = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const source = origin.current!;
    const end = target.current?.getBoundingClientRect();
    if (!end?.width || reducedMotion.matches) {
      finish();
      return;
    }
    const start = source.getBoundingClientRect();
    const dx = end.x + end.width / 2 - start.x - start.width / 2;
    const dy = end.y + end.height / 2 - start.y - start.height / 2;
    const scale = end.width / start.width;
    // Provide resolved keyframes before WebView2 hands the layer to the compositor.
    const flight = tile.current!.animate(
      [
        {
          opacity: 0,
          transform: "translate3d(0,0,0) scale(.78)",
          offset: 0,
          easing: "cubic-bezier(.2,.75,.22,1)",
        },
        { opacity: 1, transform: "translate3d(0,0,0) scale(1)", offset: 0.26 },
        {
          opacity: 1,
          transform: "translate3d(0,0,0) scale(1)",
          offset: 0.44,
          easing: "cubic-bezier(.48,.02,.2,1)",
        },
        {
          opacity: 1,
          transform:
            "translate3d(" + dx + "px," + dy + "px,0) scale(" + scale + ")",
          offset: 1,
        },
      ],
      { duration, fill: "both" },
    );
    flight.onfinish = finish;
    const skip = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
      }
      finish();
    };
    // A lost completion event must not leave the workspace obscured.
    const expiry = window.setTimeout(finish, duration + 300);
    window.addEventListener("keydown", skip, true);
    window.addEventListener("pointerdown", finish, true);
    window.addEventListener("resize", finish);
    reducedMotion.addEventListener("change", finish);
    return () => {
      clearTimeout(expiry);
      flight.onfinish = null;
      flight.cancel();
      window.removeEventListener("keydown", skip, true);
      window.removeEventListener("pointerdown", finish, true);
      window.removeEventListener("resize", finish);
      reducedMotion.removeEventListener("change", finish);
    };
  }, [target, finish]);
  return (
    <div
      className="launch"
      aria-hidden="true"
      style={{ "--flight-time": duration + "ms" } as CSSProperties}
    >
      <div className="launch-matte" />
      <div ref={origin} className="launch-center">
        <svg className="launch-orbits" viewBox="-188 -188 376 376" fill="none">
          <circle r="170" stroke="currentColor" opacity=".075" />
          <circle
            r="147"
            stroke="currentColor"
            opacity=".16"
            pathLength="120"
            strokeDasharray=".12 .88"
            strokeWidth="5"
          />
          <circle r="119" stroke="currentColor" opacity=".18" />
          <circle r="90" stroke="currentColor" opacity=".08" />
          <g className="launch-trace">
            <circle
              r="119"
              stroke="var(--blue)"
              opacity=".8"
              strokeWidth="2"
              pathLength="100"
              strokeDasharray="14 86"
              strokeLinecap="round"
              strokeDashoffset="14"
            />
            <circle cx="119" r="9" fill="var(--mint)" opacity=".14" />
            <circle cx="119" r="4" fill="var(--mint)" />
          </g>
        </svg>
        <div className="launch-title">OrbitSpace</div>
        <div ref={tile} className="launch-flight">
          <OrbitMark />
        </div>
      </div>
    </div>
  );
}
