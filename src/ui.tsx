import { useState } from "react";

import { File, Folder, ChevronRight } from "lucide-react";
import type { DistributionFocus } from "./distribution";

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
  modified?: number;
  id: number;
  name: string;
  folder: boolean;
  logical: number;
  allocated: number;
  files: number;
  parent: number;
  flags: number;
};
export type Page = {
  largest?: Row[];
  here: Row;
  items: Row[];
  crumbs: Row[];
  total: number;
  token: number;
  reportId: number;
  queryId: number;
};
export type T = (zh: string, en: string) => string;
export function Metric({ n }: { n: number }) {
  const [value, unit] = fmt(n).split(" ");
  return (
    <div className="hero-value">
      {value}
      <span className="hero-unit">{unit}</span>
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
  chartRows: Row[],
) {
  // In whole-folder mode a visible row may be in a different position or absent.
  const [hover, highlight] = useState<DistributionFocus>();
  const reset = () => highlight(undefined);
  const order = new Map(
    chartRows.slice(0, VISIBLE_ITEMS).map((r, i) => [r.id, i]),
  );
  const ratio = (row: Row) => allocationShare(row.allocated, total);
  const navigate = (r: Row) => {
    reset();
    if (r.folder) go(r.id);
    else {
      const item = document.getElementById("entry-" + r.id);
      item?.focus({ preventScroll: true });
      item?.scrollIntoView({ block: "nearest" });
    }
  };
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
        const index = order.get(r.id);
        const color =
          index === undefined ? "var(--neutral-bar)" : sliceColor(index);
        return (
          <tr
            id={"entry-" + r.id}
            tabIndex={i === 0 && !r.folder ? 0 : -1}
            key={r.id}
            onPointerEnter={() => highlight(index)}
            onPointerLeave={reset}
            onFocus={() => highlight(index)}
            onBlur={reset}
            className={
              (r.folder ? "is-folder " : "") +
              (index !== undefined && index === hover ? "is-hover" : "")
            }
            onClick={() => navigate(r)}
          >
            <td className="col-name">
              <div className="name-cell">
                <Icon className="row-icon" size={17} aria-hidden="true" />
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
                      background: color,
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
                  <span className="state-meta">{r.files.toLocaleString()}</span>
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
  return { body, hover, highlight, navigate, reset };
}
