import { useState, type CSSProperties } from "react";
import { ChevronDown, File, Folder } from "lucide-react";
import type { Row, T } from "./ui";
import { fmt, usageSlices, shareLabel, sliceColor } from "./usage";

export type DistributionFocus = number | "rest";

type Props = {
  rows: Row[];
  total: number;
  active?: DistributionFocus;
  onHighlight: (index: DistributionFocus) => void;
  onLeave: () => void;
  open: (row: Row) => void;
  t: T;
};

export function Distribution({
  rows,
  total,
  active,
  onHighlight,
  onLeave,
  open,
  t,
}: Props) {
  const [folded, setFolded] = useState(
    () => localStorage.getItem("distributionFolded") === "1",
  );
  const { parts, remainder, largest } = usageSlices(rows, total);
  if (!parts.length) return null;
  const restShare = remainder / total;
  const selected = active ?? (parts[largest].share > 0 ? largest : "rest");
  const entry = selected === "rest" ? undefined : parts[selected];
  const fraction = entry?.share ?? restShare;
  const other = t("其余占用", "Remaining");
  const name = entry?.row.name ?? other;
  const label = shareLabel(fraction);
  const title = t("空间分布", "Space usage");
  function toggle() {
    const next = !folded;
    onLeave();
    setFolded(next);
    localStorage.setItem("distributionFolded", next ? "1" : "0");
  }
  const caption =
    rows.length > parts.length
      ? t(
          "本页前 " + parts.length + " 项",
          "First " + parts.length + " on this page",
        )
      : t("本页 " + parts.length + " 项", parts.length + " on this page");
  const restNote = t(
    "当前目录中未在此列出的空间，包括筛选外和其他分页的条目",
    "Allocation outside this list, including filtered items and other pages",
  );
  return (
    <section
      className="distribution"
      aria-label={t("当前目录空间分布", "Share of current directory")}
    >
      <header className="dist-head">
        <button
          type="button"
          className="dist-toggle"
          onClick={toggle}
          aria-expanded={!folded}
          aria-controls="distribution-content"
          title={
            folded
              ? t("展开空间分布", "Show usage")
              : t("收起空间分布", "Hide usage")
          }
        >
          <ChevronDown size={15} aria-hidden="true" />
          {title}
          <span>{caption}</span>
        </button>
        {remainder > 0 && (
          <span
            className="dist-rest"
            title={restNote}
            onPointerEnter={() => {
              if (!folded) onHighlight("rest");
            }}
            onPointerLeave={onLeave}
          >
            <i />
            {other}
            <b>{fmt(remainder)}</b>
            <span>{shareLabel(restShare)}</span>
          </span>
        )}
      </header>
      <div
        className="dist-disclosure"
        id="distribution-content"
        inert={folded}
        aria-hidden={folded}
      >
        <div className="dist-clip">
          <div className="dist-layout" data-count={parts.length}>
            <div className="dist-wheel" aria-hidden="true">
              <svg viewBox="0 0 104 104" fill="none">
                <g transform="rotate(-90 52 52)" onPointerLeave={onLeave}>
                  {remainder > 0 && (
                    <circle
                      className="dist-base"
                      cx="52"
                      cy="52"
                      r="44"
                      pathLength="100"
                      strokeDasharray={
                        restShare < 1 ? restShare * 100 + " 100" : undefined
                      }
                      strokeDashoffset={-(1 - restShare) * 100}
                      strokeWidth={selected === "rest" ? 13 : 10}
                      onPointerEnter={() => onHighlight("rest")}
                    />
                  )}
                  {parts.map(
                    ({ row, share, offset }, i) =>
                      share > 0 && (
                        <circle
                          key={row.id}
                          className="dist-slice"
                          cx="52"
                          cy="52"
                          r="44"
                          pathLength="100"
                          stroke={sliceColor(i)}
                          strokeDasharray={
                            share < 1 ? share * 100 + " 100" : undefined
                          }
                          strokeDashoffset={-offset * 100}
                          strokeWidth={selected === i ? 13 : 10}
                          opacity={
                            active === undefined || selected === i ? 1 : 0.48
                          }
                          onPointerEnter={() => onHighlight(i)}
                          onClick={() => open(row)}
                        />
                      ),
                  )}
                </g>
              </svg>
              <div className="dist-readout" key={selected}>
                <strong>{label}</strong>
                <span dir="auto">{name}</span>
              </div>
            </div>
            <div className="dist-entries" onPointerLeave={onLeave}>
              {parts.map(({ row, share }, i) => {
                const Icon = row.folder ? Folder : File;
                const size = fmt(row.allocated);
                const value = shareLabel(share);
                const action = row.folder
                  ? t("进入目录", "Open folder")
                  : t("定位到列表", "Locate in list");
                return (
                  <button
                    key={row.id}
                    type="button"
                    className={
                      "dist-entry" + (selected === i ? " is-current" : "")
                    }
                    style={{ "--slice": sliceColor(i) } as CSSProperties}
                    onPointerEnter={(e) => {
                      if (e.pointerType !== "touch") onHighlight(i);
                    }}
                    onFocus={(e) => {
                      if (e.currentTarget.matches(":focus-visible"))
                        onHighlight(i);
                    }}
                    onBlur={onLeave}
                    onClick={() => open(row)}
                    title={
                      row.name +
                      " · " +
                      size +
                      " · " +
                      t("占当前目录 ", "Share of directory ") +
                      value
                    }
                    aria-label={
                      row.name + " · " + size + " · " + value + " · " + action
                    }
                  >
                    <Icon
                      className="dist-icon"
                      size={16}
                      strokeWidth={1.8}
                      aria-hidden="true"
                    />
                    <span className="dist-name" dir="auto">
                      {row.name}
                    </span>
                    <span className="dist-size">{size}</span>
                    <span className="dist-share">{value}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
