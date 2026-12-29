import { memo, useState, useLayoutEffect, useRef } from "react";
import { HardDrive } from "lucide-react";
import type { Disk, T } from "./ui";
import { fmt, pct } from "./usage";

type Slice = "used" | "free";

const Readout = memo(function Readout({ value }: { value: string }) {
  const last = useRef(value);
  const old = last.current;
  const down = parseFloat(value) < parseFloat(old);
  useLayoutEffect(() => {
    last.current = value;
  }, [value]);
  return (
    <>
      <span className="readout-text">{value}</span>
      <span aria-hidden="true" className={"readout" + (down ? " reverse" : "")}>
        {[...value].map((ch, i) => {
          const col = value.length - 1 - i;
          const before = old[old.length - 1 - col];
          if (!/^[0-9]$/.test(ch)) return <span key={col}>{ch}</span>;
          return (
            <span className="digit" key={col}>
              <span
                key={ch}
                className={
                  before && before !== ch && /^[0-9]$/.test(before)
                    ? "turn-digit"
                    : ""
                }
                data-before={before}
                style={{ animationDelay: Math.min(col, 7) * 18 + "ms" }}
              >
                {ch}
              </span>
            </span>
          );
        })}
      </span>
    </>
  );
});

export function Overview({ drive, t }: { drive?: Disk; t: T }) {
  const [pinned, setPinned] = useState<Slice>("used");
  const [highlight, setHighlight] = useState<Slice>();
  const selected = highlight ?? pinned;
  const free = selected === "free";
  const [value, unit] = drive ? fmt(drive.free).split(" ") : ["—", ""];
  const bind = (slice: Slice) => ({
    disabled: !drive,
    "aria-pressed": pinned === slice,
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType !== "touch") setHighlight(slice);
    },
    onPointerLeave: () => setHighlight(undefined),
    onFocus: (e: React.FocusEvent) => {
      if (e.currentTarget.matches(":focus-visible")) setHighlight(slice);
    },
    onBlur: () => setHighlight(undefined),
    onClick: () => setPinned(slice),
  });
  const ratio = drive?.total ? 1 - drive.free / drive.total : 0;

  const share = free ? 1 - ratio : ratio;
  const label = free ? t("可用", "Free") : t("已使用", "Used");
  function segment(e: React.PointerEvent | React.MouseEvent) {
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width - 0.5;
    const y = (e.clientY - box.top) / box.height - 0.5;
    const radius = Math.hypot(x, y);
    if (radius < 0.31 || radius > 0.47) return;
    const angle = (Math.atan2(x, -y) / (2 * Math.PI) + 1) % 1;
    return angle < ratio ? ("used" as const) : ("free" as const);
  }
  return (
    <section
      className="capacity-panel"
      data-slice={selected}
      data-inspect={highlight !== undefined || pinned === "free"}
    >
      <button
        type="button"
        className="capacity"
        disabled={!drive}
        aria-label={
          drive
            ? drive.path +
              " " +
              pct(share) +
              " " +
              label +
              " · " +
              t("切换已用和可用占比", "Toggle used and free share")
            : t("未选择磁盘", "No drive")
        }
        onPointerMove={(e) => {
          if (e.pointerType !== "touch") {
            const slice = segment(e);
            if (slice !== highlight) setHighlight(slice);
          }
        }}
        onPointerLeave={() => setHighlight(undefined)}
        onClick={(e) => {
          const slice = e.detail ? segment(e) : undefined;
          setPinned(slice ?? (pinned === "used" ? "free" : "used"));
          setHighlight(undefined);
        }}
      >
        <svg viewBox="0 0 280 280" aria-hidden="true">
          <defs>
            <linearGradient id="spectrum" x1="0" y1="0" x2="1" y2="1">
              <stop stopColor="var(--mint)" />
              <stop offset=".52" stopColor="var(--blue)" />
              <stop offset="1" stopColor="var(--indigo)" />
            </linearGradient>
          </defs>
          <circle
            cx="140"
            cy="140"
            r="109"
            className="capacity-free"
            stroke="var(--track)"
            strokeWidth="22"
            fill="none"
          />
          {ratio > 0 && (
            <>
              <circle
                cx="140"
                cy="140"
                r="109"
                pathLength="100"
                className="capacity-used"
                stroke="url(#spectrum)"
                fill="none"
                strokeWidth="22"
                strokeDasharray="100 100"
                strokeDashoffset={100 - ratio * 100}
                transform="rotate(-90 140 140)"
                strokeLinecap="round"
              />
              <circle
                cx="140"
                cy="31"
                style={{
                  transform: "rotate(" + ratio * 360 + "deg)",
                  transformOrigin: "140px 140px",
                }}
                r="5"
                fill="white"
              />
            </>
          )}
        </svg>
        <span className="capacity-readout">
          <strong>
            <Readout value={drive ? pct(share) : "—"} />
          </strong>
          <span key={selected} className="capacity-label">
            {label}
          </span>
        </span>
      </button>
      <div className="capacity-info">
        <h2>
          <HardDrive size={19} />
          {drive
            ? drive.path
            : t("选择磁盘或输入路径", "Choose a drive or enter a path")}
        </h2>
        <button className="free-space" {...bind("free")}>
          <span className="free-title">
            <i />
            {t("可用空间", "Available space")}
          </span>
          <span className="free-value">
            <Readout value={value} />
            <small>{unit}</small>
          </span>
        </button>
        <div className="capacity-split">
          <button className="used-space" {...bind("used")}>
            <span>
              <i />
              {t("已用", "Used")}
            </span>
            <b>{drive ? fmt(drive.total - drive.free) : "—"}</b>
          </button>
          <div>
            <span>{t("总容量", "Total capacity")}</span>
            <b>{drive ? fmt(drive.total) : "—"}</b>
          </div>
        </div>
      </div>
    </section>
  );
}
