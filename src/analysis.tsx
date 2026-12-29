import { ChartNoAxesCombined, X } from "lucide-react";
import { Switch } from "./controls";
import { CloudPanel } from "./cloud";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import type { Page, T } from "./ui";
import { fmt } from "./usage";
import "./analysis.css";

type Rule =
  | "windows"
  | "win_sxs"
  | "documents"
  | "chrome"
  | "edge"
  | "firefox"
  | "cargo"
  | "npm"
  | "unknown";
type Summary = {
  current: Rule;
  groups: { count: number; logical: number; allocated: number }[];
  found: number;
  items: { id: number; path: string; allocated: number; rule: Rule }[];
};
function advice(rule: Rule, t: T) {
  const browser = t("应用管理", "App managed");
  const system = t("受保护", "Protected");
  const review = t("需确认", "Review");
  const cache = t(
    "请在浏览器设置中管理缓存。",
    "Manage cached files in browser settings.",
  );
  const rules: Record<Rule, string[]> = {
    windows: [
      system,
      "Windows",
      t(
        "位于系统已知的 Windows 目录内，禁止清理。",
        "Inside the Windows system directory. Do not remove.",
      ),
    ],
    win_sxs: [
      system,
      "Windows · WinSxS",
      t(
        "系统组件存储及其子目录，禁止手动清理。",
        "Windows component store or descendant. Do not remove.",
      ),
    ],
    documents: [
      t("个人数据", "Personal"),
      t("用户文档", "Documents"),
      t(
        "位于系统登记的文档目录内，仅查看。",
        "Inside the registered Documents folder. View only.",
      ),
    ],
    chrome: [
      browser,
      "Chrome",
      t(
        "本机 Chrome 默认配置的 Cache 目录。",
        "Local Chrome default profile Cache. ",
      ) + cache,
    ],
    edge: [
      browser,
      "Edge",
      t(
        "本机 Edge 默认配置的 Cache 目录。",
        "Local Edge default profile Cache. ",
      ) + cache,
    ],
    firefox: [
      browser,
      "Firefox",
      t(
        "本机 Firefox 配置目录下的 cache2。",
        "Local Firefox profile cache2. ",
      ) + cache,
    ],
    cargo: [
      review,
      "Cargo · target",
      t(
        "同级有 Cargo.toml 且无 pom.xml。先确认构建产物可重建。",
        "Sibling Cargo.toml without pom.xml. Verify that outputs can be rebuilt.",
      ),
    ],
    npm: [
      review,
      "npm · node_modules",
      t(
        "同级有 package.json。请核实依赖来源、锁文件和本地改动。",
        "Sibling package.json. Verify dependency sources, lockfiles and local edits.",
      ),
    ],
    unknown: [
      t("未知", "Unknown"),
      t("未确认用途", "Unclassified"),
      t(
        "报告中的位置或清单证据不足，不建议删除。",
        "Insufficient location or manifest evidence. No removal recommended.",
      ),
    ],
  };
  const [risk, title, reason] = rules[rule];
  return (
    <>
      <strong>{title}</strong>
      {rule !== "unknown" && <em data-rule={rule}>{risk}</em>}
      <small>{reason}</small>
    </>
  );
}

export function AnalysisPanel({
  page,
  t,
  go,
}: {
  page: Page;
  t: T;
  go: (id: number) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [suggestions, setSuggestions] = useState(false);
  const [data, setData] = useState<Summary>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const categories = [
    t("视频", "Video"),
    t("图片", "Images"),
    t("文档", "Documents"),
    t("压缩包", "Archives"),
    t("安装程序", "Installers"),
    t("磁盘镜像", "Disk images"),
    t("开发文件", "Development"),
    t("数据库", "Databases"),
    t("其他", "Other"),
  ];
  async function open() {
    ref.current?.showModal();
    ref.current
      ?.querySelectorAll(
        ".insight-grid, .category-list, .finding-list, .insight-current",
      )
      .forEach((el) => {
        el.scrollTop = 0;
      });
    if (busy || data) return;
    setBusy(true);
    setError("");
    try {
      setData(
        await invoke<Summary>("analyze", {
          reportId: page.reportId,
          queryId: page.queryId,
          id: page.here.id,
        }),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="analysis-open tool"
        aria-label={t("智能分析", "Insights")}
        title={t("智能分析与目录建议", "Insights and suggestions")}
        onClick={open}
      >
        <ChartNoAxesCombined size={16} />
        <span>{t("智能分析", "Insights")}</span>
      </button>
      {createPortal(
        <dialog
          className="insights"
          data-suggestions={suggestions}
          onClose={() => setSuggestions(false)}
          ref={ref}
          aria-label={t("智能磁盘分析", "Disk insights")}
        >
          <header>
            <strong>{t("智能磁盘分析", "Disk insights")}</strong>
            <div className="insight-switch">
              <Switch
                name={t("分析视图", "Analysis view")}
                labels={[
                  t("本地分析", "Local analysis"),
                  t("目录建议", "Suggestions"),
                ]}
                value={+suggestions}
                change={(index) => setSuggestions(index === 1)}
              />
            </div>
            <span>
              {suggestions
                ? t(
                    "Enterprise · 当前目录与本页",
                    "Enterprise · Current folder and page",
                  )
                : t("离线 · 当前目录及子目录", "Offline · Current subtree")}
            </span>
            <button
              className="icon-button"
              aria-label={t("关闭", "Close")}
              onClick={() => ref.current?.close()}
            >
              <X size={17} />
            </button>
          </header>
          {suggestions && <CloudPanel page={page} t={t} />}
          {!suggestions && busy && (
            <p role="status">{t("正在汇总扫描报告…", "Analyzing snapshot…")}</p>
          )}
          {!suggestions && error && <p role="alert">{error}</p>}
          {data && (
            <>
              <section className="insight-current">
                <div title={page.here.name}>{page.here.name}</div>
                {advice(data.current, t)}
              </section>
              <div className="insight-grid">
                <section>
                  <h3>
                    {t("文件分类", "File types")} · {fmt(page.here.allocated)}
                  </h3>
                  <div
                    className="category-list"
                    tabIndex={0}
                    aria-label={t("文件分类", "File types")}
                  >
                    <div className="category-line">
                      <span>{t("文件类型", "Type")}</span>
                      <span>{t("数量", "Count")}</span>
                      <span>{t("实际分配", "Allocated")}</span>
                      <span>{t("逻辑大小", "Logical")}</span>
                    </div>
                    {data.groups
                      .map((g, i) => ({ ...g, i }))
                      .sort((a, b) => b.allocated - a.allocated)
                      .map((g) => (
                        <div className="category-line" key={g.i}>
                          <b>{categories[g.i]}</b>
                          <span>{g.count.toLocaleString()}</span>
                          <span>{fmt(g.allocated)}</span>
                          <span>{fmt(g.logical)}</span>
                          <i
                            style={{
                              width:
                                (100 * g.allocated) /
                                  Math.max(page.here.allocated, 1) +
                                "%",
                            }}
                          />
                        </div>
                      ))}
                    <p>
                      {t(
                        "按文件名与扩展名估算类型。硬链接按路径计数，实际分配在报告内只计一次。",
                        "Types inferred from names and extensions. Links count by path, allocation only once per report.",
                      )}
                    </p>
                    {!!(page.here.flags & 7) && (
                      <p>
                        {t(
                          "含跳过项、估算或读取异常，统计可能不完整。",
                          "Skipped, estimated or unreadable entries may affect totals.",
                        )}
                      </p>
                    )}
                  </div>
                </section>
                <section>
                  <h3>
                    {t("已识别目录", "Recognized folders")} ·{" "}
                    {data.found.toLocaleString()}
                  </h3>
                  <p>
                    {t(
                      "按占用显示前 100 项，可单击进入。嵌套目录有重叠，占用不代表可释放空间。",
                      "Top 100 by allocation. Select to browse. Nested folders may overlap. Usage is not reclaimable space.",
                    )}
                  </p>
                  <div
                    className="finding-list"
                    tabIndex={0}
                    aria-label={t("已识别目录", "Recognized folders")}
                  >
                    {!data.found && (
                      <p>
                        {t(
                          "子目录未命中已知规则，不提供删除建议。",
                          "No known matches. No removal recommended.",
                        )}
                      </p>
                    )}
                    {data.items.map((x) => (
                      <button
                        key={x.id}
                        className="finding"
                        title={x.path}
                        onClick={() => {
                          ref.current?.close();
                          go(x.id);
                        }}
                      >
                        <b>{fmt(x.allocated)}</b>
                        {advice(x.rule, t)}
                        <div>{x.path}</div>
                      </button>
                    ))}
                  </div>
                </section>
              </div>
            </>
          )}
        </dialog>,
        document.body,
      )}
    </>
  );
}
