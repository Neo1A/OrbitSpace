import type { CSSProperties } from "react";
import { File, Folder } from "lucide-react";
import type { Row, T } from "./ui";
import { fmt, usageSlices, shareLabel, sliceColor } from "./usage";

export type DistributionFocus = number | "rest";

export type ChartProps = {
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
}: ChartProps) {
  const { parts, remainder, largest } = usageSlices(rows, total);
  if (!parts.length) return null;
  const restShare = remainder / total;
  const selected = active ?? (parts[largest].share > 0 ? largest : "rest");
  const entry = selected === "rest" ? undefined : parts[selected];
  const fraction = entry?.share ?? restShare;
  const other = t("其余占用（不可进入）", "Remaining (not interactive)");
  const name = entry?.row.name ?? other;
  const label = shareLabel(fraction);
  return (
    <section className="distribution" aria-label={t("占用环图", "Usage ring")}>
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
                className={"dist-entry" + (selected === i ? " is-current" : "")}
                style={{ "--slice": sliceColor(i) } as CSSProperties}
                onPointerEnter={(e) => {
                  if (e.pointerType !== "touch") onHighlight(i);
                }}
                onFocus={(e) => {
                  if (e.currentTarget.matches(":focus-visible")) onHighlight(i);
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
    </section>
  );
}
