import { ChartPie, Columns3, LayoutDashboard, ChevronDown } from "lucide-react";
import { Distribution, type ChartProps } from "./distribution";
import { OrbitMap } from "./orbit-map";
import { fmt, shareLabel, sliceColor, usageSlices } from "./usage";
import type { T } from "./ui";

const shapes = ["bar", "orbit", "ring"] as const;
export type Shape = (typeof shapes)[number];
export function initialShape(): Shape {
  const legacy = localStorage.viz;
  const saved =
    localStorage.usageView ?? (legacy === "whole" ? "ring" : legacy);
  return shapes.find((s) => s === saved) ?? "bar";
}
type Options = {
  t: T;
  shape: Shape;
  whole: boolean;
  setShape: (shape: Shape) => void;
  setWhole: (v: boolean) => void;
};

export function ViewPicker({ t, shape, setShape, whole, setWhole }: Options) {
  const titles = [
    t("分布条", "Usage bar"),
    t("矩形图", "Treemap"),
    t("环图", "Ring"),
  ];
  return (
    <div className="view-picker">
      <label className="scope-choice">
        {whole ? t("全目录", "Entire folder") : t("本页", "This page")}
        <ChevronDown size={13} />
        <select
          aria-label={t("图表范围", "Chart scope")}
          value={whole ? "all" : "page"}
          onChange={(e) => setWhole(e.target.value === "all")}
        >
          <option value="page">
            {t("本页 · 跟随筛选", "This page · Follow filters")}
          </option>
          <option value="all">
            {t(
              "全目录 · 忽略筛选和分页",
              "Entire folder · Ignore filters and pages",
            )}
          </option>
        </select>
      </label>
      <div
        role="group"
        className="viz-switch"
        aria-label={t("图表样式", "Chart style")}
      >
        {[Columns3, LayoutDashboard, ChartPie].map((Icon, i) => (
          <button
            type="button"
            key={shapes[i]}
            aria-label={titles[i]}
            title={titles[i]}
            aria-pressed={shape === shapes[i]}
            onClick={() => setShape(shapes[i])}
          >
            <Icon size={16} aria-hidden="true" />
          </button>
        ))}
      </div>
    </div>
  );
}

function AllocationBar({
  rows,
  total,
  t,
  open,
  active,
  onHighlight,
  onLeave,
}: ChartProps) {
  const { parts, remainder } = usageSlices(rows, total);
  return (
    <div
      className="allocation-bar"
      onPointerLeave={onLeave}
      role="group"
      aria-label={t("占用分布", "Space usage")}
    >
      {parts.map(({ row, share }, i) => {
        const label = [
          row.name,
          fmt(row.allocated),
          shareLabel(share),
          row.folder
            ? t("进入目录", "Open folder")
            : t("定位到列表", "Locate in list"),
        ].join(" · ");
        return (
          share > 0 && (
            <button
              type="button"
              key={row.id}
              aria-label={label}
              title={label}
              style={{ width: share * 100 + "%", background: sliceColor(i) }}
              data-dim={active !== undefined && active !== i}
              onPointerEnter={() => onHighlight(i)}
              onFocus={() => onHighlight(i)}
              onBlur={onLeave}
              onClick={() => open(row)}
            />
          )
        );
      })}
      {remainder > 0 && (
        <span
          className="bar-rest"
          role="img"
          aria-label={t(
            "其余占用合计，不可进入",
            "Remaining usage, cannot open",
          )}
          title={t("其余占用合计，不可进入", "Remaining usage, cannot open")}
          style={{ width: (remainder / total) * 100 + "%" }}
          onPointerEnter={() => onHighlight("rest")}
        />
      )}
    </div>
  );
}

export function UsageView({
  shape,
  whole,
  filtered,
  matches,
  loading,
  ...chart
}: ChartProps & {
  shape: Shape;
  whole: boolean;
  filtered: boolean;
  matches: number;
  loading: boolean;
}) {
  const { rows, total, active, t } = chart;
  const { parts, remainder } = usageSlices(rows, total);
  const focus = typeof active === "number" ? parts[active] : undefined;
  const count = parts.length;
  if (!total || (!count && !filtered)) return null;
  const summary = whole
    ? t(
        "全目录前 " + count + " 项 · 忽略筛选和分页",
        "Top " + count + " · Ignores filters and pagination",
      )
    : filtered
      ? t(
          "筛选结果 " +
            matches.toLocaleString() +
            " 项" +
            (matches > count ? " · 本页前 " + count + " 项" : ""),
          "Filtered " +
            matches.toLocaleString() +
            (matches > count ? " · First " + count + " on page" : ""),
        )
      : t("本页前 " + count + " 项", "First " + count + " on page");
  const note =
    !whole && filtered
      ? t("含未匹配项，不可进入", "Includes nonmatches, cannot open")
      : t("汇总，不可进入", "Combined, cannot open");
  return (
    <section className="usage-view" aria-label={t("空间分布", "Space usage")}>
      {!count || shape === "bar" ? (
        <AllocationBar {...chart} />
      ) : shape === "orbit" ? (
        <OrbitMap {...chart} />
      ) : (
        <Distribution {...chart} />
      )}
      <div className="chart-scope">
        <span title={focus ? focus.row.name : summary}>
          {loading ? (
            t("正在更新…", "Updating…")
          ) : focus && shape !== "ring" ? (
            <>
              {summary} · <b>{focus.row.name}</b> · {fmt(focus.row.allocated)} ·{" "}
              {shareLabel(focus.share)}
            </>
          ) : (
            <>
              {summary} · {t("占当前目录", "Folder share")}{" "}
              {shareLabel((total - remainder) / total)}
            </>
          )}
        </span>
        {remainder > 0 && (
          <span className="dist-rest" title={note}>
            {t("其余占用", "Other")} {shareLabel(remainder / total)} · {note}
          </span>
        )}
      </div>
    </section>
  );
}
