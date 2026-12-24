import { memo, useEffect, useState, useLayoutEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowUpRight,
  Check,
  Download,
  FileText,
  HardDrive,
  Image,
  Monitor,
  FolderOpen,
} from "lucide-react";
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

function Capacity({ drive, t }: { drive?: Disk; t: T }) {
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
          {Array.from({ length: 120 }, (_, i) => (
            <path
              key={i}
              transform={"rotate(" + i * 3 + " 140 140)"}
              stroke={i % 10 ? "var(--line)" : "var(--text-subtle)"}
              d={i % 10 ? "M140 7v4" : "M140 3v9"}
            />
          ))}
          <circle
            cx="140"
            cy="140"
            r="109"
            className="capacity-free"
            stroke="var(--track)"
            strokeWidth="18"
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
                strokeWidth="18"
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
          <circle cx="140" cy="140" r="88" stroke="var(--line)" fill="none" />
        </svg>
        <span className="capacity-readout">
          <HardDrive size={22} />
          <strong>
            <Readout value={drive ? pct(share) : "—"} />
          </strong>
          <span key={selected} className="capacity-label">
            {label}
          </span>
        </span>
      </button>
      <div className="capacity-info">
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

export function Overview({
  drive,
  path,
  t,
  select,
  focus,
}: {
  drive?: Disk;
  path: string;
  t: T;
  select: (s: string) => void;
  focus: () => void;
}) {
  const [paths, setPaths] = useState<string[]>([]);
  useEffect(() => {
    invoke<string[]>("shortcuts")
      .then(setPaths)
      .catch(() => setPaths([]));
  }, []);
  const labels = [
    t("下载", "Downloads"),
    t("桌面", "Desktop"),
    t("文档", "Documents"),
    t("图片", "Pictures"),
  ];
  return (
    <div className="overview">
      <div className="overview-heading">
        <h1>{t("磁盘概览", "Storage overview")}</h1>
        <span>
          {t("所选磁盘", "Selected drive")} <b>{drive?.path ?? "—"}</b>
        </span>
      </div>
      <Capacity drive={drive} t={t} />
      <div className="overview-heading">
        <h2>{t("常用目录", "Quick locations")}</h2>
        <button onClick={focus}>
          <FolderOpen size={16} />
          {t("输入其他路径", "Enter a path")}
        </button>
      </div>
      <div className="quick">
        {[Download, Monitor, FileText, Image].map((Icon, i) => (
          <button
            key={i}
            disabled={!paths[i]}
            title={paths[i]}
            aria-pressed={!!paths[i] && path === paths[i]}
            onClick={() => select(paths[i])}
          >
            <Icon size={20} />
            {labels[i]}
            {paths[i] && path === paths[i] ? (
              <Check size={16} className="path-confirm" />
            ) : (
              <ArrowUpRight size={14} />
            )}
          </button>
        ))}
      </div>
      <p>
        {t(
          "选择目录后，点击顶部「开始扫描」。扫描只读取文件信息。",
          "Choose a folder, then click Scan above. Only file metadata is read.",
        )}
      </p>
    </div>
  );
}
