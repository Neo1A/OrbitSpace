import { useRef, useLayoutEffect, useState } from "react";

import { File, Folder, ChevronRight } from "lucide-react";
import { Distribution, type DistributionFocus } from "./distribution";
import { OrbitMap } from "./orbit-map";
import {
  fmt,
  allocationShare,
  shareLabel,
  sliceColor,
  VISIBLE_ITEMS,
} from "./usage";
export type Disk = { path: string; total: number; free: number };
export type Stats = {
  files: number;
  folders: number;
  logical: number;
  allocated: number;
  estimated: number;
  aliases: number;
  verified: number;
  batched: number;
  indexed_dirs: number;
  elapsed: number;
  mode: string;
  skipped: number;
  errors: number;
  examples: string[];
};
export type Row = {
  id: number;
  name: string;
  folder: boolean;
  logical: number;
  allocated: number;
  files: number;
  parent: number;
  flags: number;
};
export type Page = { here: Row; items: Row[]; crumbs: Row[]; total: number; token: number };
export type T = (zh: string, en: string) => string;
export function Metric({ n, big = false }: { n?: number; big?: boolean }) {
  const [value, unit] = n == null ? ["—", ""] : fmt(n).split(" ");
  return (
    <div className={(big ? "hero" : "sub") + "-value num"}>
      {value}
      <span className={(big ? "hero" : "sub") + "-unit"}>{unit}</span>
    </div>
  );
}
function NameMatch({ name, filter }: { name: string; filter: string }) {
  if (!filter) return name;
  const start = name.toLowerCase().indexOf(filter.toLowerCase());
  if (start < 0) return name;
  return (
    <>
      {name.slice(0, start)}
      <mark className="find-hit">
        {name.slice(start, start + filter.length)}
      </mark>
      {name.slice(start + filter.length)}
    </>
  );
}
export function useHighlight(
  rows: Row[],
  total: number,
  t: T,
  go: (id: number) => void,
  filter: string,
) {
  const [hover, set] = useState<DistributionFocus>();
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const tipRef = useRef<HTMLDivElement>(null),
    pos = useRef([0, 0]),
    frame = useRef(0);
  function position() {
    const el = tipRef.current;
    if (!el) return;
    const [x, y] = pos.current;
    const left =
      x + el.offsetWidth + 26 < innerWidth ? x + 15 : x - el.offsetWidth - 15;
    const top =
      y + el.offsetHeight + 24 < innerHeight
        ? y + 16
        : y - el.offsetHeight - 16;
    el.style.translate = Math.max(10, left) + "px " + Math.max(10, top) + "px";
  }
  useLayoutEffect(() => {
    position();
    return () => cancelAnimationFrame(frame.current);
  }, [hover, tooltipOpen]);
  const opening = useRef(0),
    closing = useRef(0),
    target = useRef<number | undefined>(undefined),
    shown = useRef<number | undefined>(undefined);
  const anchor = useRef([0, 0]);
  function clearHover() {
    clearTimeout(opening.current);
    clearTimeout(closing.current);
    cancelAnimationFrame(frame.current);
    shown.current = undefined;
    target.current = undefined;
    setTooltipOpen(false);
  }
  function reset() {
    clearHover();
    set(undefined);
  }
  function highlight(index: DistributionFocus) {
    clearHover();
    set(index);
  }
  useLayoutEffect(
    () => () => {
      clearTimeout(opening.current);
      clearTimeout(closing.current);
      cancelAnimationFrame(frame.current);
    },
    [],
  );
  function reveal(i: number) {
    clearTimeout(opening.current);
    clearTimeout(closing.current);
    shown.current = i;
    setTooltipOpen(true);
    set(i);
  }
  function follow(i: number, x: number, y: number) {
    if (i >= VISIBLE_ITEMS) return;
    pos.current = [x, y];
    clearTimeout(closing.current);
    if (shown.current !== undefined) {
      if (shown.current !== i) reveal(i);
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(position);
    } else {
      // Only show details once the pointer has settled. Slight tremor is fine.
      if (
        target.current === i &&
        Math.hypot(anchor.current[0] - x, anchor.current[1] - y) < 6
      )
        return;
      target.current = i;
      anchor.current = pos.current;
      clearTimeout(opening.current);
      opening.current = window.setTimeout(() => reveal(i), 165);
    }
  }
  const bind = (i: number) => ({
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType !== "touch") follow(i, e.clientX, e.clientY);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (e.pointerType !== "touch") follow(i, e.clientX, e.clientY);
    },
    onPointerLeave: () => {
      clearTimeout(opening.current);
      clearTimeout(closing.current);
      target.current = undefined;
      if (shown.current !== undefined)
        closing.current = window.setTimeout(reset, 90);
    },
    onFocus: (e: React.FocusEvent) => {
      if (i < VISIBLE_ITEMS && e.target.matches(":focus-visible")) highlight(i);
    },
    onBlur: reset,
  });
  const ratio = (row: Row) => allocationShare(row.allocated, total);
  const focus = typeof hover === "number" ? hover : -1;
  const selected =
    focus >= 0 && focus < VISIBLE_ITEMS ? rows[focus] : undefined;
  const navigate = (r: Row) => {
    reset();
    if (r.folder) go(r.id);
    else {
      const item = document.getElementById("entry-" + r.id);
      item?.focus({ preventScroll: true });
      item?.scrollIntoView({ block: "nearest" });
    }
  };
  const distribution = (
    <Distribution
      rows={rows}
      total={total}
      t={t}
      active={hover}
      onHighlight={highlight}
      onLeave={reset}
      open={navigate}
    />
  );
  const orbit = (
    <OrbitMap
      rows={rows}
      total={total}
      t={t}
      active={hover}
      onHighlight={highlight}
      onLeave={reset}
      open={navigate}
    />
  );
  const tip = tooltipOpen && selected && (
    <div ref={tipRef} role="tooltip" className="swatch-tip visible">
      <div className="swatch-tip-head">
        <i className="swatch-chip" style={{ background: sliceColor(focus) }} />
        <span className="swatch-tip-name">{selected.name}</span>
        <span className="swatch-tip-pct">{shareLabel(ratio(selected))}</span>
      </div>
      <div className="swatch-tip-grid">
        <span>{t("实际分配", "Allocated")}</span>
        <span className="swatch-tip-val">{fmt(selected.allocated)}</span>
        <span>{t("逻辑长度", "Logical")}</span>
        <span className="swatch-tip-val">{fmt(selected.logical)}</span>
      </div>
      <div className="swatch-tip-foot">
        {selected.folder ? t("点击进入目录", "Open folder") : t("文件", "File")}
      </div>
    </div>
  );
  const body = (
    <tbody
      onKeyDown={(e) => {
        if (
          e.altKey ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          e.nativeEvent.isComposing
        )
          return;
        const current = (e.target as HTMLElement).closest("tr");
        if (!current) return;
        const entries = e.currentTarget.rows;
        let index = current.sectionRowIndex;
        if (e.key === "ArrowDown") index++;
        else if (e.key === "ArrowUp") index--;
        else if (e.key === "Home") index = 0;
        else if (e.key === "End") index = entries.length - 1;
        else return;
        e.preventDefault();
        const next = entries[index];
        if (!next) return;
        (
          next.querySelector<HTMLButtonElement>(".row-name:enabled") ?? next
        ).focus({ preventScroll: true });
        next.scrollIntoView({ block: "nearest" });
      }}
    >
      {rows.map((r, i) => {
        const Icon = r.folder ? Folder : File;
        return (
          <tr
            id={"entry-" + r.id}
            tabIndex={i === 0 && !r.folder ? 0 : -1}
            key={r.id}
            {...bind(i)}
            className={
              (r.folder ? "is-folder " : "") + (i === focus ? "is-hover" : "")
            }
            onClick={() => navigate(r)}
          >
            <td className="col-name">
              <div className="name-cell">
                <i
                  className="row-swatch"
                  style={{ background: sliceColor(i) }}
                />
                <Icon className="row-icon" size={15} />
                <button
                  className="row-name"
                  title={r.name}
                  disabled={!r.folder}
                >
                  <NameMatch name={r.name} filter={filter} />
                </button>
                {[
                  [1, "denied", t("错误", "Error")],
                  [2, "estimated", t("估算", "Est.")],
                  [4, "skipped", t("跳过", "Skipped")],
                  [8, "hardlink", t("硬链接", "Link")],
                ].map(([bit, cls, label]) =>
                  r.flags & Number(bit) ? (
                    <span key={bit} className={"row-badge " + cls}>
                      {label}
                    </span>
                  ) : null,
                )}
              </div>
            </td>
            <td className="col-share">
              <div className="share-cell">
                <span className="share-pct">{shareLabel(ratio(r))}</span>
                <div className="share-line">
                  <i
                    style={{
                      transform: "scaleX(" + ratio(r) + ")",
                      background:
                        i < VISIBLE_ITEMS ? sliceColor(i) : "var(--text-muted)",
                    }}
                  />
                </div>
              </div>
            </td>
            <td className="col-alloc val-alloc">{fmt(r.allocated)}</td>
            <td className="col-logic val-logic">{fmt(r.logical)}</td>
            <td className="col-state">
              {r.folder ? (
                <>
                  <span className="state-meta">
                    {r.files.toLocaleString()} {t("文件", "files")}
                  </span>
                  <span className="drill-chev">
                    <ChevronRight size={13} />
                  </span>
                </>
              ) : null}
            </td>
          </tr>
        );
      })}
    </tbody>
  );
  return { body, distribution, orbit, tip, reset };
}
