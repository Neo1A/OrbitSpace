import { AnalysisPanel } from "./analysis";
import { SearchPanel } from "./search";
import { UsageView, ViewPicker, initialShape } from "./usage-view";
import { Sidebar } from "./sidebar";
import {
  Component,
  useCallback,
  useLayoutEffect,
  useEffect,
  useState,
  useRef,
  Fragment,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { useAdmin, useDisks, useDirectoryPage, useScan } from "./scan-hooks";
import {
  PanelLeft,
  ArrowUp,
  ScanLine,
  Info,
  History,
  Activity,
  LockKeyhole,
  GripVertical,
  Folder,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Search,
  X,
  HardDrive,
} from "lucide-react";
import { Metric, useHighlight, type Page, type T } from "./ui";
import "./style.css";
import "./workspace.css";
import { Overview } from "./overview";

import {
  useDrawer,
  usePopover,
  useReducedMotion,
  useSortMotion,
} from "./motion";
import "./launch.css";
import { Switch, ScanButton, WindowControls } from "./controls";
import "./interactions.css";
import "./distribution.css";
import { fmt } from "./usage";

// Match the initial frame to the saved appearance before React mounts.
document.documentElement.dataset.theme =
  localStorage.theme === "light" ? "light" : "dark";

// Last line of defence: a render error shows a reload prompt instead of a
// blank window.
class ErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    const en = localStorage.lang === "en";
    return (
      <div
        role="alert"
        style={{
          height: "100%",
          display: "grid",
          placeItems: "center",
          background: "var(--bg-canvas)",
          color: "var(--text-primary)",
        }}
      >
        <div style={{ textAlign: "center", padding: 24 }}>
          <p style={{ margin: "0 0 14px", fontSize: 14 }}>
            {en
              ? "Something went wrong while drawing the interface."
              : "界面绘制时出了问题。"}
          </p>
          <button
            type="button"
            onClick={() => location.reload()}
            style={{
              border: "1px solid var(--hairline-strong)",
              background: "var(--bg-surface)",
              color: "var(--text-primary)",
              borderRadius: 999,
              padding: "7px 18px",
              fontSize: 13,
              cursor: "pointer",
            }}
          >
            {en ? "Reload" : "重新加载"}
          </button>
        </div>
      </div>
    );
  }
}
function App() {
  const reduced = useReducedMotion();
  const [sidebarHidden, setSidebarHidden] = useState(
    localStorage.sidebarHidden === "1",
  );
  const [lang, setLang] = useState(+(localStorage.lang === "en")),
    [dark, setDark] = useState(localStorage.theme !== "light");
  const t: T = (zh, en) => (lang ? en : zh);
  const [fast, setFast] = useState(0);
  const [root, setRoot] = useState("");
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState("");
  const { disks, path, setPath, refresh, refreshing, refreshed } =
    useDisks(setError);
  const {
    busy,
    waiting,
    stats,
    reportId,
    active,
    disconnect,
    scan,
    cancel,
    lost,
  } = useScan();
  const access = useAdmin(busy, (report) => {
    if (disconnect(report)) {
      setPage(undefined);
      setHome(true);
      setFast(0);
      history.current.clear();
      setError(
        t(
          "管理员扫描报告已失效，请重新普通扫描",
          "Admin report expired. Run a standard scan.",
        ),
      );
    }
  });
  const { requesting } = access;
  const [id, setId] = useState(0),
    [offset, setOffset] = useState(0),
    [filter, setFilter] = useState(""),
    [kind, setKind] = useState(0),
    [sort, setSort] = useState("allocated"),
    [asc, setAsc] = useState(false);
  const [tab, setActiveTab] = useState(0),
    [modal, setModal] = useState(false),
    [help, setHelp] = useState(false);
  const address = useRef<HTMLInputElement>(null),
    search = useRef<HTMLInputElement>(null),
    canvas = useRef<HTMLDivElement>(null);
  const direction = useRef<"up" | "down" | "enter" | null>(null),
    rowMotion = useRef<Animation | null>(null),
    pendingFocus = useRef<number | "first" | null>(null),
    resultScroll = useRef(0),
    crumbs = useRef<HTMLElement>(null);
  const history = useRef(
    new Map<
      number,
      {
        filter: string;
        kind: number;
        offset: number;
        sort: string;
        asc: boolean;
        scroll: number;
      }
    >(),
  );
  const pendingScroll = useRef<number | null>(null);
  const measureSort = useSortMotion(canvas, page);
  const sorting = useRef(false);
  const [home, setHome] = useState(false);
  const trail = useRef<{ back: number[]; forward: number[] }>({
    back: [],
    forward: [],
  });
  const [shape, setShape] = useState(initialShape);
  const [whole, setWhole] = useState(
    () =>
      localStorage.usageScope === "all" ||
      (!localStorage.usageScope && localStorage.viz === "whole"),
  );
  const rows = page?.items ?? [],
    here = page?.here,
    preview = home || (!stats && !busy);
  const location = preview ? path : root;
  const drive = disks.find((d) =>
    location
      .replaceAll("/", "\\")
      .toUpperCase()
      .startsWith(d.path.toUpperCase()),
  );
  const chartRows = whole ? (page?.largest ?? rows) : rows;
  const max = Math.max(0, Math.ceil((page?.total ?? 0) / 100) - 1) * 100;
  const { body, hover, highlight, navigate, reset } = useHighlight(
    rows,
    here?.allocated ?? 0,
    t,
    go,
    filter,
    chartRows,
  );
  const fallback = stats?.mode.includes("回退"),
    indexed = stats?.mode.includes("快速树");
  const mode = fallback
    ? t("已回退至普通", "Standard fallback")
    : stats?.mode.includes("USN")
      ? t(
          stats.mode.replace("NTFS 快速树 · ", ""),
          stats.mode
            .replace("NTFS 快速树 · ", "")
            .replace("建库", "build")
            .replace("恢复", "restore")
            .replace("增量", "update")
            .replace("条变更", "changes")
            .replace("未持久化", "save failed"),
        )
      : stats?.mode.includes("会话缓存")
        ? t("快速树 · 缓存索引", "Fast tree · Cached index")
        : indexed
          ? t("快速树 · 实验性", "Fast tree · Beta")
          : stats?.mode.includes("读取")
            ? t("正在读取索引", "Reading index")
            : !stats && fast
              ? t("快速树 · 实验性", "Fast tree · Beta")
              : t("普通扫描", "Standard");
  useLayoutEffect(() => {
    document.documentElement.lang = lang ? "en" : "zh-CN";
    localStorage.lang = lang ? "en" : "zh";
    document.documentElement.dataset.theme = localStorage.theme = dark
      ? "dark"
      : "light";
  }, [dark, lang]);
  function clear() {
    setFilter("");
    setKind(0);
    setOffset(0);
  }
  function travel(side: "back" | "forward") {
    if (!page || loading || busy || preview) return;
    const next = trail.current[side].pop();
    if (next === undefined) return;
    trail.current[side === "back" ? "forward" : "back"].push(page.here.id);
    go(next, true);
  }
  function go(next: number, retrace = false) {
    if (!active.current && (loading || page?.here.id === next)) return;
    direction.current = active.current
      ? "enter"
      : page?.crumbs.some((c) => c.id === next)
        ? "up"
        : "down";
    pendingFocus.current = null;
    if (
      page &&
      !active.current &&
      document.activeElement?.matches(":focus-visible")
    ) {
      const parentIndex = page.crumbs.findIndex((c) => c.id === next);
      pendingFocus.current =
        parentIndex >= 0
          ? (page.crumbs[parentIndex + 1]?.id ?? "first")
          : "first";
    }
    reset();
    if (!active.current && page && next !== page.here.id) {
      if (!retrace) {
        trail.current.back.push(page.here.id);
        trail.current.forward = [];
      }
      history.current.set(page.here.id, {
        filter,
        kind,
        offset,
        sort,
        asc,
        scroll: canvas.current?.scrollTop ?? 0,
      });
      const remembered =
        (retrace || direction.current === "up") && history.current.get(next);
      if (remembered) {
        setFilter(remembered.filter);
        setKind(remembered.kind);
        setOffset(remembered.offset);
        setSort(remembered.sort);
        setAsc(remembered.asc);
        pendingScroll.current = remembered.scroll;
      } else {
        clear();
        pendingScroll.current = 0;
      }
    } else {
      clear();
      pendingScroll.current = 0;
    }
    setId(next);
  }
  useLayoutEffect(() => {
    if (crumbs.current) crumbs.current.scrollLeft = crumbs.current.scrollWidth;
  }, [page?.here.id, preview, sidebarHidden, lang]);
  useLayoutEffect(() => {
    if (reduced) {
      rowMotion.current?.cancel();
    }
  }, [reduced]);
  useLayoutEffect(() => {
    if (!page || preview) return;
    const area = canvas.current;
    if (pendingScroll.current !== null) {
      area?.scrollTo(0, pendingScroll.current);
      pendingScroll.current = null;
    }
    const panel = area?.querySelector("tbody");
    const focus = pendingFocus.current;
    pendingFocus.current = null;
    if (focus !== null) {
      const row =
        typeof focus === "number"
          ? document.getElementById("entry-" + focus)
          : null;
      const item = row || panel?.rows[0];
      const next =
        item?.querySelector<HTMLElement>(".row-name:enabled") ??
        item ??
        crumbs.current?.querySelector<HTMLElement>(".crumb.current");
      next?.focus({ preventScroll: true });
      if (row && !direction.current) row.scrollIntoView({ block: "nearest" });
    }
    const move = direction.current;
    direction.current = null;
    if (!panel || !move || reduced) return;
    const x = move === "down" ? 12 : move === "up" ? -12 : 0;
    const running = rowMotion.current?.playState === "running";
    const start = running ? getComputedStyle(panel) : null;
    const from = {
      opacity: start?.opacity ?? 0.52,
      transform:
        start?.transform ?? "translate(" + x + "px," + (x ? 0 : 5) + "px)",
    };
    rowMotion.current?.cancel();
    rowMotion.current = panel.animate(
      [from, { opacity: 1, transform: "none" }],
      { duration: 195, easing: "cubic-bezier(.2,.75,.22,1)" },
    );
  }, [page, preview, reduced]);
  function turn(n: number) {
    const next = Math.max(0, Math.min(max, n));
    if (next === offset || loading) return;
    direction.current = next > offset ? "down" : "up";
    pendingFocus.current = document.activeElement?.closest("tbody")
      ? "first"
      : null;
    reset();
    setOffset(next);
    pendingScroll.current = 0;
  }
  const loading = useDirectoryPage(
    {
      reportId: busy || preview ? 0 : reportId,
      id,
      offset,
      filter,
      kind,
      sort,
      asc,
    },
    (next) => {
      if (sorting.current && !direction.current) measureSort();
      sorting.current = false;
      setPage(next);
      reset();
    },
    (message) => {
      sorting.current = false;
      setPage(undefined);
      setError(message);
    },
  );
  function setup(target?: string, focus = false) {
    if (active.current) return;
    reset();
    if (!preview) {
      resultScroll.current = canvas.current?.scrollTop ?? 0;
      setHome(true);
    }
    if (target !== undefined) {
      setPath(target);
      setError("");
    }
    if (focus)
      requestAnimationFrame(() => {
        address.current?.focus();
        address.current?.select();
      });
  }
  function returnToReport() {
    if (!page) return;
    pendingScroll.current = resultScroll.current;
    direction.current = "enter";
    setHome(false);
    setError("");
  }
  async function run(directory?: string) {
    if (requesting) return;
    if (active.current) {
      try {
        await cancel();
      } catch (e) {
        setError(String(e));
      }
      return;
    }
    const target = (directory ?? path).trim().replaceAll("/", "\\");
    if (!target) return;
    const previous = {
      root,
      sort,
      asc,
      page,
      id,
      offset,
      filter,
      kind,
      home,
      scroll: preview ? resultScroll.current : (canvas.current?.scrollTop ?? 0),
    };
    setHome(false);
    const pending = scan(target, !!fast);
    setError("");
    setRoot(target);
    setPage(undefined);
    go(0);
    try {
      await pending;
      if (directory) setPath(directory);
      trail.current = { back: [], forward: [] };
      history.current.clear();
      resultScroll.current = 0;
    } catch (e) {
      if (reportId && lost.current === reportId) return;
      direction.current = null;
      pendingScroll.current = previous.scroll;
      setSort(previous.sort);
      setAsc(previous.asc);
      setPage(previous.page);
      setId(previous.id);
      setRoot(previous.root);
      setOffset(previous.offset);
      setFilter(previous.filter);
      setKind(previous.kind);
      setHome(!previous.page && previous.home);
      const cancelled = String(e).includes("已取消");
      setError(cancelled ? t("扫描已取消", "Scan cancelled") : String(e));
    }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        document.querySelector("dialog[open]") ||
        (e.target instanceof HTMLSelectElement && !e.ctrlKey)
      )
        return;
      if (
        !modal &&
        !help &&
        !preview &&
        e.altKey &&
        (e.key === "ArrowLeft" || e.key === "ArrowRight")
      ) {
        e.preventDefault();
        travel(e.key === "ArrowLeft" ? "back" : "forward");
        return;
      }
      if (e.isComposing || e.defaultPrevented) return;
      if ((modal || help) && e.key === "Tab") {
        const controls = document.querySelectorAll<HTMLElement>(
          ".drawer.open button:not([tabindex='-1']):enabled,.popover.open button:enabled",
        );
        if (controls.length) {
          const first = controls[0],
            last = controls[controls.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
        return;
      }
      if (e.key === "Escape") {
        if (modal) closeDrawer();
        else if (help) setHelp(false);
        else if (preview && page) returnToReport();
        else if (!preview && !busy) clear();
        return;
      }
      if (modal || help) return;
      if (
        (e.ctrlKey || e.metaKey) &&
        ["l", "f"].includes(e.key.toLowerCase())
      ) {
        e.preventDefault();
        if (e.key.toLowerCase() === "l") {
          if (!busy) setup(undefined, true);
          return;
        }
        const field = search;
        field.current?.focus();
        field.current?.select();
        return;
      }
      if (preview || e.target instanceof HTMLInputElement || !here || loading)
        return;
      if ((e.altKey && e.key === "ArrowUp") || e.key === "Backspace") {
        e.preventDefault();
        if (here.id) go(here.parent);
      }
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "ArrowRight") turn(offset + 100);
      if (e.key === "ArrowLeft") turn(offset - 100);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function head(key: string, label: string) {
    return (
      <button
        className={
          "sort-btn" + (sort === key ? " active" : "") + (asc ? " asc" : "")
        }
        onClick={() => {
          reset();
          sorting.current = true;
          setOffset(0);
          setAsc(sort === key ? !asc : key === "name");
          setSort(key);
        }}
      >
        {label}
        {sort === key && (
          <span className="sort-arrow" aria-hidden="true">
            ↓
          </span>
        )}
      </button>
    );
  }
  const sortOrder = (key: string) =>
    sort === key
      ? asc
        ? ("ascending" as const)
        : ("descending" as const)
      : undefined;
  const note =
    error ||
    (!preview && fallback
      ? t(
          "索引不可用，已使用普通扫描",
          "Index unavailable. Using standard scan.",
        )
      : "");
  const drawerClose = useRef<HTMLButtonElement>(null);
  const helpButton = useRef<HTMLButtonElement>(null);
  const popover = usePopover(help, helpButton);
  const origin = useRef<HTMLElement | null>(null);
  const closeDrawer = useCallback(() => setModal(false), []);
  const drawer = useDrawer(modal, closeDrawer);
  function setTab(index: number) {
    if (!modal) {
      origin.current = document.activeElement as HTMLElement | null;
      reset();
    }
    setActiveTab(index);
    setModal(true);
  }
  useLayoutEffect(() => {
    if (modal) {
      drawerClose.current?.focus({ preventScroll: true });
    } else if (help) {
      popover.current?.querySelector("button")?.focus({ preventScroll: true });
    } else if (origin.current) {
      const prevOrigin = origin.current;
      origin.current = null;
      (prevOrigin.isConnected ? prevOrigin : address.current)?.focus({
        preventScroll: true,
      });
    }
  }, [help, modal]);
  const chips = stats
    ? ([
        [stats.errors, "err", t("错误", "Errors"), 1],
        [stats.estimated, "est", t("估算", "Estimated"), 2],
        [stats.skipped, "skip", t("跳过", "Skipped"), 2],
      ] as const)
    : [];
  const elapsed = stats ? (stats.elapsed / 1000).toFixed(2) + " s" : "—";
  const restored = stats?.mode.includes("USN 恢复");
  const shortMode = mode.startsWith("USN ") ? mode.split(" · ")[0] : mode;
  const timing = restored ? t("用时 ", " in ") : " · ";
  const filtered = !!filter || kind !== 0;
  const diagnostics = [
    [t("扫描目标", "Scan target"), root || path],
    ...chips.map(([n, , label]) => [label, n]),
    [t("文件", "Files"), stats?.files.toLocaleString()],
    [t("目录", "Folders"), stats?.folders.toLocaleString()],
    [t("批量读取", "Batched"), stats?.batched],
    [t("索引命中", "Index hits"), stats?.verified],
    [t("命中目录", "Folders with hits"), stats?.indexed_dirs],
    [t("重复硬链接", "Duplicate links"), stats?.aliases],
  ];

  const nextScan = t("新扫描", "New scan");
  const sidebarLabel = sidebarHidden
    ? t("显示侧栏", "Show sidebar")
    : t("隐藏侧栏", "Hide sidebar");
  return (
    <>
      <div
        className={
          "app" +
          (preview ? " home" : "") +
          (sidebarHidden ? " no-sidebar" : "")
        }
        inert={modal || help}
      >
        <Sidebar
          {...access}
          {...{
            drive,
            disks,
            location,
            busy,
            t,
            refresh,
            refreshing,
            refreshed,
            dark,
            lang,
          }}
          changeTheme={setDark}
          changeLanguage={setLang}
          select={setup}
          hidden={sidebarHidden}
        />
        <main className="main">
          <header className="topbar" data-tauri-drag-region="">
            <button
              className="sidebar-toggle icon-button"
              title={sidebarLabel}
              aria-label={sidebarLabel}
              aria-expanded={!sidebarHidden}
              aria-controls="sidebar"
              onClick={() => {
                setSidebarHidden(!sidebarHidden);
                localStorage.sidebarHidden = sidebarHidden ? "0" : "1";
              }}
            >
              <PanelLeft size={18} />
            </button>
            {preview || busy || !page ? (
              <>
                <h1 data-tauri-drag-region="">
                  {preview
                    ? t("磁盘概览", "Storage overview")
                    : busy
                      ? t("正在扫描", "Scanning")
                      : t("扫描结果", "Scan results")}
                </h1>
                {preview && page && (
                  <button
                    className="back-overview tool"
                    onClick={returnToReport}
                  >
                    <History size={16} />
                    {t("返回扫描结果", "Back to results")}
                  </button>
                )}
              </>
            ) : (
              <>
                <div className="disk-nav">
                  <button
                    className="icon-button"
                    aria-label={t("后退", "Back")}
                    title={t("后退", "Back") + " (Alt+←)"}
                    disabled={loading || !trail.current.back.length}
                    onClick={() => travel("back")}
                  >
                    <ChevronLeft size={18} />
                  </button>
                  <button
                    className="icon-button"
                    aria-label={t("前进", "Forward")}
                    title={t("前进", "Forward") + " (Alt+→)"}
                    disabled={loading || !trail.current.forward.length}
                    onClick={() => travel("forward")}
                  >
                    <ChevronRight size={18} />
                  </button>
                  <button
                    className="icon-button up-btn"
                    aria-label={t("上一级", "Up one level")}
                    title={t("上一级", "Up one level") + " (Alt+↑)"}
                    disabled={!here?.id || loading}
                    onClick={() => here && go(here.parent)}
                  >
                    <ArrowUp size={16} />
                  </button>
                </div>
                <nav
                  ref={crumbs}
                  className="breadcrumbs"
                  aria-label={t("当前路径", "Current path")}
                  data-tauri-drag-region=""
                >
                  {page.crumbs.map((c, i) => (
                    <Fragment key={c.id}>
                      {i > 0 && (
                        <ChevronRight className="crumb-sep" size={13} />
                      )}
                      <button
                        className={
                          "crumb" + (c.id === page.here.id ? " current" : "")
                        }
                        aria-current={
                          c.id === page.here.id ? "location" : undefined
                        }
                        onClick={() => go(c.id)}
                        title={c.name}
                      >
                        {c.name}
                      </button>
                    </Fragment>
                  ))}
                </nav>
                <div className="report-tools">
                  <div className="report-actions" inert={loading}>
                    <AnalysisPanel
                      key={"insights-" + page.queryId}
                      page={page}
                      t={t}
                      go={go}
                    />
                    <SearchPanel
                      key={"search-" + page.queryId}
                      page={page}
                      t={t}
                      go={go}
                      rescan={run}
                    />
                  </div>
                  <button
                    className="new-scan tool"
                    title={nextScan + " (Ctrl+L)"}
                    onClick={() => setup(undefined, true)}
                  >
                    <ScanLine size={16} />
                    {nextScan}
                  </button>
                </div>
              </>
            )}
            <WindowControls t={t} />
          </header>
          {note && !busy && (
            <div className="status-slot" role="status">
              <div className="status-pill">
                <Info size={15} />
                <span className="status-pill-text">{note}</span>
                {error ? (
                  <button
                    className="icon-button"
                    aria-label={t("关闭", "Close")}
                    onClick={() => setError("")}
                  >
                    <X size={14} />
                  </button>
                ) : (
                  <button onClick={() => setTab(0)}>
                    {t("诊断详情", "Details")}
                  </button>
                )}
              </div>
            </div>
          )}
          <div
            className="canvas"
            ref={canvas}
            onScroll={() => {
              setHelp(false);
              reset();
            }}
          >
            {preview ? (
              <div className="start-pane">
                <Overview drive={drive} t={t} />
                <form
                  className="command-island"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run();
                  }}
                >
                  <div className="setup-heading">
                    <label htmlFor="scan-path">
                      {t("扫描位置", "Scan location")}
                    </label>
                    <Switch
                      name={t("扫描方式", "Scan mode")}
                      labels={[t("普通", "Standard"), t("快速树", "Fast tree")]}
                      value={fast}
                      change={setFast}
                    />
                  </div>
                  <div className="scan-form">
                    <div className="path-field">
                      <Folder size={17} />
                      <input
                        id="scan-path"
                        title={path}
                        className="cmd-input"
                        ref={address}
                        value={path}
                        spellCheck={false}
                        aria-keyshortcuts="Control+L"
                        aria-label={t("扫描路径", "Target path")}
                        placeholder={t("输入完整路径", "Enter a path")}
                        onChange={(e) => {
                          setPath(e.target.value);
                          setError("");
                        }}
                      />
                      <kbd>Ctrl L</kbd>
                    </div>
                    <ScanButton
                      t={t}
                      busy={false}
                      waiting={false}
                      disabled={requesting || !path.trim()}
                    />
                  </div>
                  <p className="scan-hint">
                    <LockKeyhole size={13} />
                    {fast
                      ? t(
                          "快速树适用于 NTFS 整盘扫描。索引不可用时会自动切换到普通扫描。",
                          "For NTFS drives. Standard scanning takes over when the index is unavailable.",
                        )
                      : t(
                          "本地只读扫描，仅访问文件信息。",
                          "Read-only scan of local file metadata.",
                        )}
                  </p>
                </form>
              </div>
            ) : busy || !page ? (
              <div className="progress-view" role="status">
                <div className={"scan-activity" + (waiting ? " stopping" : "")}>
                  <HardDrive size={26} />
                </div>
                <h2>
                  {waiting
                    ? t("正在停止扫描…", "Stopping…")
                    : busy
                      ? mode
                      : t("正在汇总…", "Preparing results…")}
                </h2>
                <p className="progress-path" title={root}>
                  {root}
                </p>
                {stats && (
                  <p>
                    {stats.folders.toLocaleString()} {t("个目录", "folders")} ·{" "}
                    {stats.files.toLocaleString()} {t("个文件", "files")} ·{" "}
                    {elapsed}
                  </p>
                )}
                {busy && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      run();
                    }}
                  >
                    <ScanButton
                      t={t}
                      busy={busy}
                      waiting={waiting}
                      disabled={waiting}
                    />
                  </form>
                )}
                {!busy && error && (
                  <button
                    className="new-scan tool"
                    onClick={() => setup(undefined, true)}
                  >
                    {nextScan}
                  </button>
                )}
              </div>
            ) : (
              <div className="canvas-inner">
                <section
                  className="folder-summary"
                  aria-label={t("当前目录统计", "Current folder totals")}
                >
                  <div className="summary-line">
                    <div className="current-figures">
                      <div className="current-size">
                        <Metric n={page.here.allocated} />
                        <span>{t("当前目录分配", "Folder allocation")}</span>
                      </div>
                      <div className="folder-details">
                        <span>
                          {t("逻辑长度", "Logical")}{" "}
                          <b>{fmt(page.here.logical)}</b>
                        </span>
                        <span className="folder-count">
                          {page.here.files.toLocaleString()}{" "}
                          {t(
                            "个文件 · 含子目录",
                            page.here.files === 1
                              ? "file · incl. subfolders"
                              : "files · incl. subfolders",
                          )}
                        </span>
                        <button
                          aria-label={t("统计口径", "Accounting rules")}
                          ref={helpButton}
                          className="help-btn icon-button"
                          aria-haspopup="dialog"
                          aria-expanded={help}
                          title={t("统计口径", "Accounting rules")}
                          onClick={() => {
                            origin.current = helpButton.current;
                            reset();
                            setHelp(true);
                          }}
                        >
                          <Info size={15} />
                        </button>
                      </div>
                    </div>
                    <ViewPicker
                      t={t}
                      shape={shape}
                      whole={whole}
                      setShape={(v) => {
                        reset();
                        setShape(v);
                        localStorage.usageView = v;
                      }}
                      setWhole={(v) => {
                        reset();
                        setWhole(v);
                        localStorage.usageScope = v ? "all" : "page";
                      }}
                    />
                  </div>
                  <UsageView
                    t={t}
                    rows={chartRows}
                    total={page.here.allocated}
                    shape={shape}
                    whole={whole}
                    loading={loading}
                    filtered={filtered}
                    matches={page.total}
                    active={hover}
                    onHighlight={highlight}
                    onLeave={reset}
                    open={(row) => {
                      if (loading) return;
                      if (row.folder || rows.some((r) => r.id === row.id)) {
                        navigate(row);
                        return;
                      }
                      pendingFocus.current = row.id;
                      clear();
                      setSort("allocated");
                      setAsc(false);
                    }}
                  />
                </section>
                <section className="list-toolbar">
                  <div className="search-wrap">
                    <Search size={15} />
                    <input
                      ref={search}
                      aria-label={t("过滤当前目录", "Filter directory")}
                      className="search-input"
                      placeholder={t("过滤当前目录…", "Filter directory…")}
                      aria-keyshortcuts="Control+F"
                      value={filter}
                      onChange={(e) => {
                        setFilter(e.target.value);
                        setOffset(0);
                      }}
                    />
                    {filter ? (
                      <span className="search-count" key={page.total}>
                        {loading ? "…" : page.total.toLocaleString()}
                      </span>
                    ) : (
                      <kbd className="search-hotkey">Ctrl F</kbd>
                    )}
                    {filter && (
                      <button
                        aria-label={t("清除搜索", "Clear search")}
                        className="search-clear"
                        onClick={() => {
                          setFilter("");
                          setOffset(0);
                          search.current?.focus();
                        }}
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                  <Switch
                    name={t("条目类型", "Entry type")}
                    labels={[
                      t("全部", "All"),
                      t("文件夹", "Folders"),
                      t("文件", "Files"),
                      t("异常", "Issues"),
                    ]}
                    value={kind}
                    change={(n) => {
                      setKind(n);
                      setOffset(0);
                    }}
                  />
                </section>
                <section aria-busy={loading} className="stream-wrap">
                  <table
                    className="stream-table"
                    aria-label={t("目录条目", "Directory entries")}
                  >
                    <thead>
                      <tr>
                        <th className="col-name" aria-sort={sortOrder("name")}>
                          {head("name", t("名称", "Name"))}
                        </th>
                        <th className="col-share">{t("目录占比", "Share")}</th>
                        <th
                          className="col-alloc num-col"
                          aria-sort={sortOrder("allocated")}
                        >
                          {head("allocated", t("实际分配", "Allocated"))}
                        </th>
                        <th
                          className="col-logic num-col"
                          aria-sort={sortOrder("logical")}
                        >
                          {head("logical", t("逻辑长度", "Logical"))}
                        </th>
                        <th className="col-state num-col">
                          {t("文件数", "Files")}
                        </th>
                      </tr>
                    </thead>
                    {body}
                  </table>
                  {!rows.length && (
                    <div className="empty-state">
                      <Folder size={24} />
                      <p>
                        {filtered
                          ? t("没有匹配项", "No matches")
                          : t("此目录为空", "This folder is empty")}
                      </p>
                      {filtered ? (
                        <button className="ghost-btn" onClick={clear}>
                          {t("清除筛选条件", "Reset filters")}
                        </button>
                      ) : null}
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
          {!preview && page && stats && (
            <footer className="report-footer">
              <div
                className="scan-summary"
                aria-label={t("本次扫描合计", "Scan totals")}
              >
                <button
                  className="scan-overview"
                  title={
                    mode + " · " + t("查看本次扫描诊断", "View diagnostics")
                  }
                  onClick={() => setTab(0)}
                >
                  <Activity size={15} />
                  <span>
                    {shortMode}
                    {timing}
                    {elapsed}
                  </span>
                  <ChevronRight size={13} />
                </button>
                <div className="scan-totals">
                  <span>{t("本次扫描", "Scan")}</span>
                  {chips.map(([n, cls, label, index]) => (
                    <button
                      key={cls}
                      className={"stat-chip " + (n ? cls : "")}
                      onClick={() => setTab(index)}
                      title={t(
                        "本次扫描合计，点击查看诊断",
                        "Scan totals · View diagnostics",
                      )}
                    >
                      {!!n && <i className="dot" />}
                      {label} {n.toLocaleString()}
                    </button>
                  ))}
                </div>
              </div>
              <div className="dock">
                <span aria-live="polite" className="dock-meta">
                  {max > 0 && rows.length > 0
                    ? offset + 1 + "–" + (offset + rows.length) + " / "
                    : ""}
                  {page.total.toLocaleString()}{" "}
                  {t("项", page.total === 1 ? "item" : "items")}
                </span>
                {max > 0 && (
                  <>
                    {" "}
                    <button
                      aria-label={t("首页", "First")}
                      className="dock-btn icon-button"
                      disabled={!offset}
                      onClick={() => turn(0)}
                    >
                      <ChevronsLeft size={15} />
                    </button>
                    <button
                      aria-label={t("上一页", "Previous")}
                      className="dock-btn icon-button"
                      disabled={!offset}
                      onClick={() => turn(offset - 100)}
                    >
                      <ChevronLeft size={15} />
                    </button>
                    <span className="dock-page">
                      {offset / 100 + 1} / {max / 100 + 1}
                    </span>
                    <button
                      aria-label={t("下一页", "Next")}
                      className="dock-btn icon-button"
                      disabled={offset >= max}
                      onClick={() => turn(offset + 100)}
                    >
                      <ChevronRight size={15} />
                    </button>
                    <button
                      aria-label={t("末页", "Last")}
                      className="dock-btn icon-button"
                      disabled={offset >= max}
                      onClick={() => turn(max)}
                    >
                      <ChevronsRight size={15} />
                    </button>
                  </>
                )}
              </div>
            </footer>
          )}
        </main>
      </div>
      {help && <div className="shield" onClick={() => setHelp(false)} />}
      <div
        ref={popover}
        className={"popover" + (help ? " open" : "")}
        inert={!help}
        role="dialog"
        aria-label={t("统计口径", "Accounting rules")}
        aria-modal="true"
      >
        <button
          className="drawer-close"
          style={{ float: "right" }}
          aria-label={t("关闭", "Close")}
          onClick={() => setHelp(false)}
        >
          <X size={16} />
        </button>
        <h4>{t("统计口径", "Accounting rules")}</h4>
        {here && here.logical !== here.allocated && (
          <p className="size-difference">
            {t(
              "当前目录的逻辑长度与实际分配相差 ",
              "Logical and allocated sizes differ by ",
            )}
            {fmt(Math.abs(here.logical - here.allocated))}
          </p>
        )}
        <ul>
          <li>
            {t(
              "容量和文件数包含当前目录的全部子目录，不随列表筛选改变。",
              "Folder usage and file count include all descendants, regardless of filters.",
            )}
          </li>
          <li>
            {t(
              "逻辑长度按路径累计；已识别硬链接的磁盘占用仅计一次。",
              "Logical size counts each path. Allocation counts recognized hard links once.",
            )}
          </li>
          <li>
            {t(
              "无法读取分配信息时按逻辑长度估算。扫描跳过重解析点。",
              "Missing allocation is estimated from length. Reparse points are skipped.",
            )}
          </li>
          <li>
            {t(
              "错误、估算和跳过数量为整次扫描合计。异常筛选包含子目录中的问题。",
              "Issue counts cover the scan. The Issues filter includes descendant problems.",
            )}
          </li>
          <li>
            {t(
              "不包含卷元数据，扫描期间的变化可能影响结果。",
              "Volume metadata is excluded. Files may change during scanning.",
            )}
          </li>
        </ul>
      </div>
      <div
        ref={drawer.shade}
        className={"drawer-backdrop" + (modal ? " open" : "")}
        onClick={closeDrawer}
      />
      <aside
        ref={drawer.panel}
        className={"drawer" + (modal ? " open" : "")}
        inert={!modal}
        role="dialog"
        aria-label={t("扫描诊断", "Diagnostics")}
        aria-modal="true"
      >
        <div ref={drawer.handle} className="drawer-head">
          <GripVertical size={17} aria-hidden="true" />
          <h3>
            {t("本次扫描诊断 · 整个报告", "Scan diagnostics · Entire report")}
          </h3>
          <button
            ref={drawerClose}
            className="drawer-close"
            aria-label={t("关闭", "Close")}
            onClick={closeDrawer}
          >
            <X size={17} />
          </button>
        </div>
        <div className="drawer-tabs">
          <Switch
            labels={[
              t("扫描模式", "Mode"),
              t("读取错误", "Errors"),
              t("估算与跳过", "Estimates & skips"),
            ]}
            name={t("诊断分类", "Diagnostic category")}
            value={tab}
            change={setTab}
          />
        </div>
        <div className="drawer-body" key={tab}>
          {tab === 0 ? (
            <div className="diag-card">
              <div className="diag-card-title">
                {mode} · {elapsed}
              </div>
              <p>
                {restored
                  ? t(
                      "本次使用 USN 恢复已有索引。显示的是本次恢复模式的总耗时，不是首次冷扫描耗时。",
                      "This run restored a USN index. Elapsed time covers this run, not a cold scan.",
                    )
                  : fallback
                    ? t(
                        "索引不可用，已切换到普通扫描。请检查卷格式、路径和读取权限。",
                        "Index unavailable. Check the volume format, path and permissions.",
                      )
                    : !indexed
                      ? t(
                          "逐项读取目录和文件信息，未使用快速树索引。",
                          "Files and folders enumerated without the fast tree index.",
                        )
                      : t(
                          "管理员快速树使用 NTFS 变更日志更新目录索引。需要逐项重新枚举时，请选择普通扫描。",
                          "Admin fast tree updates the index using the NTFS change journal. Choose Standard to enumerate every entry again.",
                        )}
              </p>
              <div className="diag-kv">
                {diagnostics.map(([k, v]) => (
                  <Fragment key={k}>
                    <span>{k}</span>
                    <span>{v ?? "—"}</span>
                  </Fragment>
                ))}
              </div>
            </div>
          ) : !stats ? (
            <div className="diag-card">{t("尚无扫描记录", "No scan yet")}</div>
          ) : tab === 1 ? (
            <>
              <div className="diag-card">
                {t("读取错误", "Read errors")} · {stats.errors}
                <p>
                  {t("最多显示 8 条示例路径。", "Up to eight sample paths.")}
                </p>
              </div>
              {stats.examples.map((x, i) => (
                <div className="diag-row diag-path" key={i}>
                  {x}
                </div>
              ))}
            </>
          ) : (
            <div className="diag-card">
              <div className="diag-card-title">
                {t("估算", "Estimated")} · {stats.estimated}
              </div>
              <p>
                {t(
                  "元数据不可用时按逻辑长度估算，可能重复计量。",
                  "Logical size is substituted when metadata is missing.",
                )}
              </p>
              <div className="diag-card-title">
                {t("跳过", "Skipped")} · {stats.skipped}
              </div>
              <p>
                {t(
                  "跳过重解析点，包括目录联接和符号链接。",
                  "Includes reparse points such as junctions and symlinks.",
                )}
              </p>
            </div>
          )}
        </div>
        <div className="drawer-foot">
          <span>
            {t("向右拖动标题栏关闭", "Drag the header right to dismiss")}
          </span>
          <span>Esc</span>
        </div>
      </aside>
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
