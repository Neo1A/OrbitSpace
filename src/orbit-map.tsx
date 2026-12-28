import { useMemo, type CSSProperties } from "react";
import { File, Folder, Orbit } from "lucide-react";
import type { Row, T } from "./ui";
import type { DistributionFocus } from "./distribution";
import { fmt, usageSlices, shareLabel, sliceColor } from "./usage";
import "./orbit-map.css";

type Props = {
  rows: Row[];
  total: number;
  active?: DistributionFocus;
  onHighlight: (index: DistributionFocus) => void;
  onLeave: () => void;
  open: (row: Row) => void;
  t: T;
};

type Tile = {
  key: string;
  row?: Row;
  index: number; // -1 = remainder
  share: number;
  bytes: number;
  x: number;
  y: number;
  w: number;
  h: number;
};

// Squarified treemap layout in a 100 x 38.5 coordinate space (the CSS
// container keeps roughly that aspect ratio). Areas stay proportional to
// allocation; a small floor keeps tiny entries visible and clickable.
function layout(
  items: { key: string; row?: Row; index: number; bytes: number }[],
  total: number,
): Tile[] {
  const W = 100;
  const H = 38.5;
  const floor = total * 0.012;
  const weighted = items
    .map((item) => ({ ...item, weight: Math.max(item.bytes, floor) }))
    .sort((a, b) => b.weight - a.weight);
  const sum = weighted.reduce((acc, item) => acc + item.weight, 0);
  if (!sum) return [];
  const scale = (W * H) / sum;
  const tiles: Tile[] = [];
  let rect = { x: 0, y: 0, w: W, h: H };
  let queue = weighted.map((item) => ({ ...item, area: item.weight * scale }));

  const worst = (areas: number[], side: number) => {
    const totalArea = areas.reduce((a, b) => a + b, 0);
    const max = Math.max(...areas);
    const min = Math.min(...areas);
    return Math.max(
      (side * side * max) / (totalArea * totalArea),
      (totalArea * totalArea) / (side * side * min),
    );
  };

  while (queue.length) {
    const side = Math.min(rect.w, rect.h);
    const row = [queue[0]];
    let rest = queue.slice(1);
    while (
      rest.length &&
      worst(
        row.map((r) => r.area),
        side,
      ) >=
        worst(
          [...row, rest[0]].map((r) => r.area),
          side,
        )
    ) {
      row.push(rest[0]);
      rest = rest.slice(1);
    }
    const rowArea = row.reduce((a, r) => a + r.area, 0);
    if (rect.w >= rect.h) {
      const stripW = rowArea / rect.h;
      let y = rect.y;
      for (const item of row) {
        const h = item.area / stripW;
        tiles.push({
          ...item,
          share: total > 0 ? item.bytes / total : 0,
          x: rect.x,
          y,
          w: stripW,
          h,
        });
        y += h;
      }
      rect = { x: rect.x + stripW, y: rect.y, w: rect.w - stripW, h: rect.h };
    } else {
      const stripH = rowArea / rect.w;
      let x = rect.x;
      for (const item of row) {
        const w = item.area / stripH;
        tiles.push({
          ...item,
          share: total > 0 ? item.bytes / total : 0,
          x,
          y: rect.y,
          w,
          h: stripH,
        });
        x += w;
      }
      rect = { x: rect.x, y: rect.y + stripH, w: rect.w, h: rect.h - stripH };
    }
    queue = rest;
  }
  return tiles;
}

// Deterministic starfield so re-renders do not reshuffle the sky.
const STARS = Array.from({ length: 42 }, (_, i) => {
  const a = Math.sin(i * 127.1) * 43758.5453;
  const b = Math.sin(i * 311.7) * 12543.123;
  return {
    left: (a - Math.floor(a)) * 100,
    top: (b - Math.floor(b)) * 100,
    size: 1 + ((i * 7) % 3) * 0.7,
    delay: (i % 9) * 0.35,
  };
});

export function OrbitMap({
  rows,
  total,
  active,
  onHighlight,
  onLeave,
  open,
  t,
}: Props) {
  const { parts, remainder } = usageSlices(rows, total);
  const tiles = useMemo(() => {
    const items: {
      key: string;
      row?: Row;
      index: number;
      bytes: number;
    }[] = parts.map(({ row }, i) => ({
      key: "row-" + row.id,
      row,
      index: i,
      bytes: row.allocated,
    }));
    if (remainder > 0)
      items.push({ key: "rest", row: undefined, index: -1, bytes: remainder });
    return layout(items, total);
    // rows identity changes per page fetch; parts derive from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, total, remainder]);
  if (!parts.length) return null;
  const caption =
    rows.length > parts.length
      ? t(
          "本页前 " + parts.length + " 项",
          "First " + parts.length + " on this page",
        )
      : t("本页 " + parts.length + " 项", parts.length + " on this page");
  const other = t("其余占用", "Remaining");
  return (
    <section
      className="orbit-map"
      aria-label={t("当前目录轨道星图", "Orbit map of current directory")}
    >
      {STARS.map((star, i) => (
        <i
          key={i}
          className="om-star"
          aria-hidden="true"
          style={{
            left: star.left + "%",
            top: star.top + "%",
            width: star.size,
            height: star.size,
            animationDelay: star.delay + "s",
          }}
        />
      ))}
      <div className="om-orbit" aria-hidden="true">
        <i />
      </div>
      <header className="om-head">
        <span className="om-title">
          <Orbit size={15} aria-hidden="true" />
          {t("轨道星图", "Orbit map")}
          <span>{caption}</span>
        </span>
        <span className="om-hint">
          {t("块越大占得越多 · 点击进入", "Bigger block, bigger share · click to open")}
        </span>
      </header>
      <div className="om-field" onPointerLeave={onLeave}>
        {tiles.map((tile, order) => {
          const rest = tile.index < 0;
          const row = tile.row;
          const name = rest ? other : row!.name;
          const size = fmt(tile.bytes);
          const share = shareLabel(tile.share);
          const selected = rest ? active === "rest" : active === tile.index;
          const dimmed = active !== undefined && !selected;
          const compact = tile.share < 0.045;
          const tiny = tile.share < 0.016;
          const Icon = row?.folder ? Folder : File;
          const style = {
            left: "calc(" + tile.x + "% + 3px)",
            top: "calc(" + (tile.y / 38.5) * 100 + "% + 3px)",
            width: "calc(" + tile.w + "% - 6px)",
            height: "calc(" + (tile.h / 38.5) * 100 + "% - 6px)",
            "--tile": rest ? "#5b6b8c" : sliceColor(tile.index),
            animationDelay: order * 70 + "ms",
          } as CSSProperties;
          const label =
            name +
            " · " +
            size +
            " · " +
            share +
            (rest
              ? ""
              : " · " +
                (row!.folder
                  ? t("进入目录", "Open folder")
                  : t("定位到列表", "Locate in list")));
          const inner = (
            <>
              <span className="om-sweep" aria-hidden="true" />
              {!tiny && (
                <span className="om-tile-name" dir="auto">
                  {!compact && (
                    <Icon size={14} strokeWidth={1.9} aria-hidden="true" />
                  )}
                  <span className="om-name-text">{name}</span>
                </span>
              )}
              {!compact && (
                <span className="om-tile-meta num">
                  {size} · {share}
                </span>
              )}
            </>
          );
          const className =
            "om-tile" +
            (selected ? " is-current" : "") +
            (dimmed ? " is-dim" : "") +
            (rest ? " is-rest" : "") +
            (compact ? " is-compact" : "");
          return rest ? (
            <div
              key={tile.key}
              className={className}
              style={style}
              role="img"
              aria-label={label}
              title={label}
              onPointerEnter={(e) => {
                if (e.pointerType !== "touch") onHighlight("rest");
              }}
            >
              {inner}
            </div>
          ) : (
            <button
              key={tile.key}
              type="button"
              className={className}
              style={style}
              title={label}
              aria-label={label}
              onPointerEnter={(e) => {
                if (e.pointerType !== "touch") onHighlight(tile.index);
              }}
              onFocus={(e) => {
                if (e.currentTarget.matches(":focus-visible"))
                  onHighlight(tile.index);
              }}
              onBlur={onLeave}
              onClick={() => open(row!)}
            >
              {inner}
            </button>
          );
        })}
      </div>
    </section>
  );
}
