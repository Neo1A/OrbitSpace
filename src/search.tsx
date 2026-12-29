import {
  Search,
  SlidersHorizontal,
  ChevronLeft,
  ChevronRight,
  Folder,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { createPortal } from "react-dom";
import type { Page, Row, T } from "./ui";
import { fmt } from "./usage";
import "./search.css";

const additionalFields = [
  "extensions",
  "exclude",
  "metric",
  "min",
  "max",
  "after",
  "before",
] as const;
function countAdditional(form: HTMLFormElement) {
  const data = new FormData(form);
  return additionalFields.filter((key) =>
    key === "metric"
      ? data.get(key) === "logical"
      : String(data.get(key) ?? "").trim() !== "",
  ).length;
}

type Hit = [Row, string];
type Hits = { done: boolean; total: number; items: Hit[] };
type Props = {
  page: Page;
  t: T;
  go: (id: number) => void;
  rescan: (path: string) => void;
};
function day(value: string, end = false) {
  const date = new Date(value + "T00:00:00");
  if (end) date.setDate(date.getDate() + 1);
  return date.getTime() / 1000;
}
export function SearchPanel({ page, t, go, rescan }: Props) {
  const [advanced, setAdvanced] = useState(false);
  const [moreCount, setMoreCount] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const sequence = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Hits>();
  const [selected, setSelected] = useState(new Map<number, Row>());
  const [focus, setFocus] = useState<Hit>();
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(0);
  const [kind, setKind] = useState("file");
  const applied = useRef<object>({});
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  function cancel() {
    sequence.current++;
    setBusy(false);
  }
  async function load(q: object, start: number) {
    const token = ++sequence.current;
    setBusy(true);
    setError("");
    setFocus(undefined);
    setResult(undefined);
    try {
      while (token === sequence.current) {
        const hits = await invoke<Hits>("search", {
          reportId: page.reportId,
          queryId: page.queryId,
          q,
          offset: start,
        });
        if (token !== sequence.current) return;
        if (hits.done) {
          setResult(hits);
          setOffset(start);
          setFocus(hits.items[0]);
          break;
        }
      }
    } catch (e) {
      if (token === sequence.current) setError(String(e));
    } finally {
      if (token === sequence.current) setBusy(false);
    }
  }
  function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const field = (name: string) => String(data.get(name) ?? "").trim();
    const bytes = (name: string) => Math.round(Number(field(name)) * 1048576);
    const min = bytes("min"),
      max = field("max") ? bytes("max") : null;
    const after = field("after") ? day(field("after")) : 0;
    const before = field("before") ? day(field("before"), true) : null;
    if ((max !== null && min > max) || (before !== null && after >= before)) {
      setAdvanced(true);
      setError(t("请检查大小或日期范围", "Check size and date ranges"));
      return;
    }
    applied.current = {
      root: field("scope") === "all" ? 0 : page.here.id,
      direct: field("scope") === "direct",
      kind: limit ? "file" : kind,
      limit,
      pattern: field("pattern"),
      extensions: field("extensions"),
      exclude: field("exclude"),
      logical: field("metric") === "logical",
      min,
      max,
      after,
      before,
    };
    setSelected(new Map());
    void load(applied.current, 0);
  }
  function clearAdditional(form: HTMLFormElement) {
    for (const key of additionalFields) {
      const field = form.elements.namedItem(key);
      if (
        field instanceof HTMLInputElement ||
        field instanceof HTMLSelectElement
      )
        field.value = key === "metric" ? "allocated" : "";
    }
    setMoreCount(0);
    form.requestSubmit();
  }
  const [item, path] = focus ?? [];
  const stamp = (r: Row) =>
    r.modified
      ? new Date(r.modified * 1000).toLocaleString()
      : t("未知", "Unknown");
  const sum = (key: "allocated" | "logical") =>
    fmt([...selected.values()].reduce((s, r) => s + r[key], 0));
  const action = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    }
  };
  const close = () => {
    cancel();
    dialog.current?.close();
  };
  return (
    <>
      <button
        className="search-open tool"
        aria-label={t("报告搜索", "Find files")}
        title={t("报告搜索与大文件", "Search report and large files")}
        onClick={() => {
          dialog.current?.showModal();
          dialog.current
            ?.querySelector<HTMLInputElement>("[name=pattern]")
            ?.select();
          if (!result) dialog.current?.querySelector("form")?.requestSubmit();
        }}
      >
        <Search size={16} />
        <span>{t("报告搜索", "Find files")}</span>
      </button>
      {createPortal(
        <dialog
          ref={dialog}
          className="disk-search"
          onCancel={cancel}
          aria-label={t("报告搜索", "Report search")}
        >
          <header>
            <strong>{t("报告搜索", "Report search")}</strong>
            <span>{t("仅搜索本地扫描快照", "Local snapshot only")}</span>
            <button
              className="icon-button"
              aria-label={t("关闭", "Close")}
              onClick={close}
            >
              <X size={17} />
            </button>
          </header>
          <form
            onChange={(e) => setMoreCount(countAdditional(e.currentTarget))}
            onSubmit={(e) => {
              e.preventDefault();
              submit(e.currentTarget);
            }}
          >
            <label>
              {t("名称", "Name")}
              <input
                name="pattern"
                maxLength={120}
                placeholder="*report?.pdf"
              />
            </label>
            <label>
              {t("范围", "Scope")}
              <select name="scope">
                <option value="all">{t("整个报告", "Entire report")}</option>
                <option value="tree">{t("当前及子目录", "Subtree")}</option>
                <option value="direct">
                  {t("当前目录", "Current directory")}
                </option>
              </select>
            </label>
            <label>
              {t("类型", "Type")}
              <select
                value={kind}
                disabled={!!limit}
                onChange={(e) => setKind(e.target.value)}
              >
                <option value="file">{t("文件", "Files")}</option>
                <option value="folder">{t("目录", "Folders")}</option>
                <option value="all">{t("全部", "All")}</option>
              </select>
            </label>
            <label>
              {t("大文件排行", "Largest files")}
              <select
                name="limit"
                value={limit}
                onChange={(e) => {
                  setLimit(+e.target.value);
                  if (+e.target.value) setKind("file");
                }}
              >
                <option value="0">{t("不限", "Unlimited")}</option>
                <option value="100">Top 100</option>
                <option value="1000">Top 1,000</option>
              </select>
            </label>
            <button
              className="advanced-toggle tool"
              type="button"
              aria-controls="extra-filters"
              aria-expanded={advanced}
              onClick={(e) => {
                const form = e.currentTarget.form!;
                if (advanced && !form.reportValidity()) return;
                setAdvanced(!advanced);
              }}
            >
              <SlidersHorizontal size={15} />
              {t("更多筛选", "Filters")}
              {moreCount > 0 && <b>{moreCount}</b>}
            </button>
            <button className="primary" type="submit">
              {t("搜索", "Search")}
            </button>
            <div
              className="extra-filters"
              id="extra-filters"
              hidden={!advanced}
            >
              <label>
                {t("扩展名", "Extensions")}
                <input
                  name="extensions"
                  placeholder="zip, rar"
                  maxLength={160}
                />
              </label>
              <label>
                {t("排除目录名", "Exclude folders")}
                <input
                  name="exclude"
                  placeholder="Temp, cache"
                  maxLength={240}
                />
              </label>
              <label>
                {t("大小降序", "Largest first")}
                <select name="metric">
                  <option value="allocated">
                    {t("实际分配", "Allocated")}
                  </option>
                  <option value="logical">{t("逻辑大小", "Logical")}</option>
                </select>
              </label>
              {["min", "max"].map((name, i) => (
                <label key={name}>
                  {i ? t("最大", "Max") : t("最小", "Min")} MiB
                  <input
                    type="number"
                    min="0"
                    max="8589934591"
                    step="any"
                    name={name}
                  />
                </label>
              ))}
              <label>
                {t("修改起始", "Modified from")}
                <input type="date" name="after" min="1970-01-01" />
              </label>
              <label>
                {t("修改截止", "Modified through")}
                <input type="date" name="before" min="1970-01-01" />
              </label>
              <div className="extra-note">
                <span>
                  {t(
                    "日期筛选仅适用于文件",
                    "Date filters apply to files only",
                  )}
                </span>
                <button
                  type="button"
                  className="tool"
                  disabled={!moreCount}
                  onClick={(e) => clearAdditional(e.currentTarget.form!)}
                >
                  {t("重置更多筛选", "Reset filters")}
                </button>
              </div>
            </div>
          </form>
          {error && <div role="alert">{error}</div>}
          <div className="hit-nav" aria-live="polite">
            {busy ? (
              <button onClick={cancel}>{t("取消搜索", "Cancel search")}</button>
            ) : (
              result && (
                <>
                  <b>
                    {result.total.toLocaleString()}{" "}
                    {t("项", result.total === 1 ? "item" : "items")}
                  </b>
                  {result.total > 100 && (
                    <>
                      <button
                        className="icon-button"
                        aria-label={t("上一页", "Previous")}
                        disabled={!offset}
                        onClick={() => load(applied.current, offset - 100)}
                      >
                        <ChevronLeft size={15} />
                      </button>
                      {Math.floor(offset / 100) + 1} /{" "}
                      {Math.ceil(result.total / 100)}
                      <button
                        className="icon-button"
                        aria-label={t("下一页", "Next")}
                        disabled={offset + 100 >= result.total}
                        onClick={() => load(applied.current, offset + 100)}
                      >
                        <ChevronRight size={15} />
                      </button>
                    </>
                  )}
                </>
              )
            )}
            <span>
              {t("已勾选文件", "Checked files")} {selected.size}
              {selected.size > 0 && (
                <>
                  {" "}
                  · {t("分配", "Allocated")} {sum("allocated")} ·{" "}
                  {t("逻辑", "Logical")} {sum("logical")}
                </>
              )}
            </span>
            {selected.size > 0 && (
              <button className="tool" onClick={() => setSelected(new Map())}>
                {t("清除勾选", "Uncheck all")}
              </button>
            )}
          </div>
          <section className="hit-list" key={offset}>
            <div>
              <i />
              <span>{t("名称与路径", "Name and path")}</span>
              <span>{t("分配", "Allocated")}</span>
              <span>{t("逻辑", "Logical")}</span>
              <span>{t("修改时间", "Modified")}</span>
            </div>
            {result?.items.map((hit) => {
              const [r, p] = hit;
              return (
                <div key={r.id} data-active={r.id === item?.id}>
                  {r.folder ? (
                    <Folder size={16} />
                  ) : (
                    <input
                      type="checkbox"
                      aria-label={p}
                      checked={selected.has(r.id)}
                      onChange={(e) => {
                        const next = new Map(selected);
                        if (e.target.checked) next.set(r.id, r);
                        else next.delete(r.id);
                        setSelected(next);
                      }}
                    />
                  )}
                  <button
                    title={p}
                    aria-current={r.id === item?.id ? "true" : undefined}
                    onClick={() => setFocus(hit)}
                  >
                    {r.name}
                    <small>{p}</small>
                  </button>
                  <span>{fmt(r.allocated)}</span>
                  <span>{fmt(r.logical)}</span>
                  <span>{stamp(r)}</span>
                </div>
              );
            })}
            {result && !result.total && (
              <p>{t("没有符合条件的条目", "No matching items")}</p>
            )}
          </section>
          {item && path && (
            <footer>
              <p
                title={
                  path +
                  " · " +
                  item.allocated.toLocaleString() +
                  " B / " +
                  item.logical.toLocaleString() +
                  " B"
                }
              >
                <strong>
                  {t("当前行操作", "Current row actions")} · {item.name}
                </strong>{" "}
                {item.folder && (
                  <>
                    {" "}
                    · {item.files} {t("个文件", "files")}
                  </>
                )}{" "}
                {item.flags & 8
                  ? t("硬链接，已去重", "Duplicate link")
                  : item.flags & 7
                    ? t("含估算或跳过项", "Estimated or incomplete")
                    : ""}{" "}
                <span>{path}</span>
              </p>
              <div className="row-actions">
                <button
                  onClick={() => {
                    close();
                    go(item.folder ? item.id : item.parent);
                  }}
                >
                  {t("在报告中打开目录", "Browse folder")}
                </button>
                <button
                  onClick={() =>
                    action(() => invoke("reveal", { path, select: true }))
                  }
                >
                  {t("在资源管理器中选中", "Select in File Explorer")}
                </button>
                <button
                  onClick={() =>
                    action(() => invoke("reveal", { path, select: false }))
                  }
                >
                  {t("用资源管理器打开所在目录", "Open parent in Explorer")}
                </button>
                <button
                  onClick={() =>
                    action(() => navigator.clipboard.writeText(item.name))
                  }
                >
                  {t("复制名称", "Copy name")}
                </button>
                <button
                  onClick={() =>
                    action(() => navigator.clipboard.writeText(path))
                  }
                >
                  {t("复制路径", "Copy path")}
                </button>
                {item.folder && (
                  <button
                    onClick={() => {
                      close();
                      rescan(path);
                    }}
                  >
                    {t("以此目录重扫", "Rescan as root")}
                  </button>
                )}
              </div>
            </footer>
          )}
        </dialog>,
        document.body,
      )}
    </>
  );
}
