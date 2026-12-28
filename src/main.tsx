import { CloudPanel } from "./cloud";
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
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ShieldCheck,
  ShieldPlus,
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
import {
  Metric,
  useHighlight,
  type Disk,
  type Page,
  type Stats,
  type T,
} from "./ui";
import "./style.css";
import "./workspace.css";
import { Overview } from "./overview";
import { Launch, OrbitMark } from "./launch";
import {
  useDrawer,
  usePopover,
  useReducedMotion,
  useSortMotion,
} from "./motion";
import "./launch.css";
import {
  Switch,
  ScanButton,
  Daylight,
  RefreshDrives,
  WindowControls,
} from "./controls";
import "./interactions.css";
import "./distribution.css";
import { fmt, pct } from "./usage";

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
          fontFamily: "var(--font-ui)",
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
  const [launching, setLaunching] = useState(!reduced);
  const mark = useRef<HTMLSpanElement>(null);
  const finishLaunch = useCallback(() => setLaunching(false), []);
  const [lang, setLang] = useState(+(localStorage.lang === "en")),
    [dark, setDark] = useState(localStorage.theme !== "light");
  const t: T = (zh, en) => (lang ? en : zh);
  const [disks, setDisks] = useState<Disk[]>([]),
    [path, setPath] = useState(""),
    [fast, setFast] = useState(0);
  const [root, setRoot] = useState(""),
    [stats, setStats] = useState<Stats>(),
    [page, setPage] = useState<Page>(),
    [busy, setBusy] = useState(false),
    [waiting, setWaiting] = useState(false),
    [error, setError] = useState("");
  const [admin, setAdmin] = useState<boolean>();
  const [requesting, setRequesting] = useState(false);
  const [adminNote, setAdminNote] = useState<
    "cancel" | "enabled" | "disconnected" | "failed" | "release" | "unknown"
  >();
  useEffect(() => {
    invoke<boolean>("is_elevated")
      .then(setAdmin)
      .catch(() => setAdminNote("unknown"));
    const disconnect = listen("admin-disconnected", () => {
      setAdmin(false);
      setAdminNote("disconnected");
    });
    return () => {
      disconnect.then((off) => off());
    };
  }, []);
  async function enableAdmin() {
    if (admin !== false || requesting || busy) return;
    setRequesting(true);
    setAdminNote(undefined);
    try {
      const granted = await invoke<boolean>("enable_admin");
      setAdmin(granted);
      setAdminNote(granted ? "enabled" : "cancel");
    } catch (error) {
      setAdminNote(error === "release_only" ? "release" : "failed");
    } finally {
      setRequesting(false);
    }
  }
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
    canvas = useRef<HTMLDivElement>(null),
    active = useRef(false);
  const [refreshed, setRefreshed] = useState(0);
  const [loading, setLoading] = useState(false),
    [refreshing, setRefreshing] = useState(false);
  const job = useRef(0),
    // Job whose final result (or failure) is already applied; late progress
    // events for it must not overwrite the settled stats.
    settled = useRef(0),
    lastFilter = useRef(""),
    direction = useRef<"up" | "down" | "enter" | null>(null),
    rowMotion = useRef<Animation | null>(null),
    pendingFocus = useRef<number | "first" | null>(null),
    resultScroll = useRef(0),
    crumbs = useRef<HTMLElement>(null);
  const drive = disks.find((d) =>
    path.toUpperCase().startsWith(d.path.toUpperCase()),
  );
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
  const [viz, setViz] = useState<"orbit" | "ring">(() =>
    localStorage.viz === "ring" ? "ring" : "orbit",
  );
  const rows = page?.items ?? [],
    here = page?.here,
    preview = home || (!stats && !busy);
  const max = Math.max(0, Math.ceil((page?.total ?? 0) / 100) - 1) * 100;
  const awaitingAllocation = busy && stats?.mode.includes("读取");
  const allocated = awaitingAllocation ? undefined : (here?.allocated ?? stats?.allocated);
  const logical = here?.logical ?? stats?.logical;
  const { body, distribution, orbit, tip, reset } = useHighlight(
    rows,
    here?.allocated ?? 0,
    t,
    go,
    filter,
  );
  const fallback = stats?.mode.includes("回退"),
    indexed = stats?.mode.includes("快速树");
  const mode = fallback
    ? t("已回退至普通", "Standard fallback")
    : stats?.mode.includes("USN")
      ? t(stats.mode.replace("NTFS 快速树 · ", ""), stats.mode.replace("NTFS 快速树 · ", "").replace("建库","build").replace("恢复","restore").replace("增量","update").replace("条变更","changes").replace("未持久化","save failed"))
    : stats?.mode.includes("会话缓存")
      ? t("快速树 · 缓存索引", "Fast tree · Cached index")
      : indexed
        ? t("快速树 · 实验性", "Fast tree · Beta")
        : stats?.mode.includes("读取")
          ? t("正在读取索引", "Reading index")
          : !stats && fast
            ? t("快速树 · 实验性", "Fast tree · Beta")
            : t("普通扫描", "Standard");
  function refresh(manual = false) {
    setRefreshing(true);
    invoke<Disk[]>("disks")
      .then((d) => {
        setDisks(d);
        if (manual) setRefreshed((n) => n + 1);
        setPath((p) => p || d[0]?.path || "");
      })
      .catch((e) => setError(String(e)))
      .finally(() => setRefreshing(false));
  }
  useEffect(() => {
    refresh();
    const sub = listen<[number, Stats]>("progress", (e) => {
      if (
        active.current &&
        job.current === e.payload[0] &&
        settled.current !== e.payload[0]
      )
        setStats(e.payload[1]);
    });
    return () => {
      sub.then((off) => off());
    };
  }, []);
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
  function go(next: number) {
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
      history.current.set(page.here.id, {
        filter,
        kind,
        offset,
        sort,
        asc,
        scroll: canvas.current?.scrollTop ?? 0,
      });
      const remembered =
        direction.current === "up" && history.current.get(next);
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
  }, [page?.here.id, preview]);
  useLayoutEffect(() => {
    if (reduced) {
      rowMotion.current?.cancel();
      setLaunching(false);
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
        area?.querySelector<HTMLElement>(".crumb.current");
      next?.focus({ preventScroll: true });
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
  useEffect(() => {
    if (!stats || busy || preview) {
      sorting.current = false;
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    const delay = filter && filter !== lastFilter.current ? 140 : 0;
    lastFilter.current = filter;
    const timer = setTimeout(
      () =>
        invoke<Page>("page", {
          id,
          offset,
          filter,
          kind: ["all", "folder", "file", "issue"][kind],
          sort,
          asc,
        })
          .then((p) => {
            if (live) {
              if (sorting.current && !direction.current) measureSort();
              sorting.current = false;
              setPage(p);
              reset();
            }
          })
          .catch((e) => {
            if (live) {
              sorting.current = false;
              setError(String(e));
            }
          })
          .finally(() => {
            if (live) setLoading(false);
          }),
      delay,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [stats, busy, id, offset, filter, kind, sort, asc, preview]);
  async function run() {
    if (requesting) return;
    if (active.current) {
      if (!waiting) {
        setWaiting(true);
        try {
          await invoke("cancel", { job: job.current });
        } catch (e) {
          setWaiting(false);
          setError(String(e));
        }
      }
      return;
    }
    const target = path.trim().replaceAll("/", "\\");
    if (!target) return;
    const token = ++job.current;
    const previous = {
      root,
      stats,
      page,
      id,
      offset,
      filter,
      kind,
      home,
      scroll: canvas.current?.scrollTop ?? 0,
    };
    setHome(false);
    active.current = true;
    setBusy(true);
    setError("");
    setRoot(target);
    setStats(undefined);
    setPage(undefined);
    go(0);
    try {
      const result = await invoke<Stats>("start", {
        path: target,
        bulk: !!fast,
        job: token,
      });
      settled.current = token;
      setStats(result);
      history.current.clear();
      resultScroll.current = 0;
    } catch (e) {
      settled.current = token;
      direction.current = null;
      pendingScroll.current = previous.scroll;
      setStats(previous.stats);
      setPage(previous.page);
      setId(previous.id);
      setRoot(previous.root);
      setOffset(previous.offset);
      setFilter(previous.filter);
      setKind(previous.kind);
      setHome(previous.home);
      const cancelled = String(e).includes("已取消");
      setError(cancelled ? t("扫描已取消", "Scan cancelled") : String(e));
    } finally {
      active.current = false;
      setBusy(false);
      setWaiting(false);
    }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented || document.querySelector("dialog.cloud-panel[open]")) return;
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
        else if (tip) reset();
        else if (!preview && !busy) clear();
        return;
      }
      if (modal || help) return;
      if (
        (e.ctrlKey || e.metaKey) &&
        ["l", "f"].includes(e.key.toLowerCase())
      ) {
        e.preventDefault();
        const field = e.key.toLowerCase() === "l" ? address : search;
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
        disabled={!page}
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
    (waiting
      ? t("正在取消扫描…", "Cancelling…")
      : busy
        ? mode
        : fallback && !preview
          ? t(
              "索引不可用，已使用普通扫描",
              "Index unavailable. Using standard scan.",
            )
          : fast && !/^\w:[\\/]$/.test(path)
            ? t(
                "快速树仅支持 NTFS 盘符根目录，其他路径使用普通扫描",
                "Fast mode requires an NTFS drive root. Other paths use standard scan.",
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
  const diff = (logical ?? 0) - (allocated ?? 0);
  const chips = stats
    ? ([
        [stats.errors, "err", t("错误", "Errors"), 1],
        [stats.estimated, "est", t("估算", "Estimated"), 2],
        [stats.skipped, "skip", t("跳过", "Skipped"), 2],
      ] as const)
    : [];
  const diagnostics = [
    [t("扫描目标", "Scan target"), root || path],
    [t("扫描模式", "Mode"), mode],
    [t("文件", "Files"), stats?.files],
    [t("目录", "Folders"), stats?.folders],
    [t("批量读取", "Batched"), stats?.batched],
    [t("索引命中", "Index hits"), stats?.verified],
    [t("命中目录", "Folders with hits"), stats?.indexed_dirs],
    [t("重复硬链接", "Duplicate links"), stats?.aliases],
  ];
  return (
    <>
      <div className="ambient-bg" />
      <div className="noise-layer" />
      <div
        className={
          "app" +
          (preview ? " home" : "") +
          (launching && !reduced ? " launching" : "")
        }
        inert={modal || help}
      >
        <aside className="rail">
          <div className="brand" data-tauri-drag-region="">
            <button
              type="button"
              className="brand-action"
              onClick={() => setLaunching(true)}
              disabled={reduced || busy}
              aria-label={
                reduced || busy
                  ? "OrbitSpace"
                  : t("重播 OrbitSpace 启动动画", "Replay OrbitSpace launch")
              }
              title={
                reduced || busy
                  ? "OrbitSpace"
                  : t("重播启动动画", "Replay launch")
              }
            >
              <span className="brand-mark" ref={mark}>
                <OrbitMark />
              </span>
              <span className="brand-name">OrbitSpace</span>
            </button>
            <RefreshDrives
              refresh={() => refresh(true)}
              refreshing={refreshing}
              success={refreshed}
              t={t}
            />
          </div>
          {page && (
            <button
              className="back-overview"
              onClick={() => {
                reset();
                if (!home) {
                  resultScroll.current = canvas.current?.scrollTop ?? 0;
                  canvas.current?.scrollTo(0, 0);
                } else {
                  pendingScroll.current = resultScroll.current;
                  direction.current = "enter";
                }
                setHome(!home);
              }}
            >
              <HardDrive size={16} />
              {home
                ? t("返回扫描结果", "Back to results")
                : t("磁盘概览", "Overview")}
            </button>
          )}
          <div className="rail-head">
            <div className="rail-title">
              {t("下次扫描目标", "Next scan target")}
            </div>
            <div className="rail-sub">
              {t("选择盘符填入路径", "Select a drive to fill the path")}
            </div>
          </div>
          <div className="drive-list">
            {disks.map((d) => {
              const viewing =
                !preview && root.toUpperCase().startsWith(d.path.toUpperCase());
              const target = drive === d;
              const used = d.total ? 1 - d.free / d.total : 0;
              return (
                <button
                  key={d.path}
                  aria-pressed={target}
                  className={
                    "drive-item" +
                    (target ? " is-target" : "") +
                    (viewing ? " is-viewing" : "")
                  }
                  onClick={() => {
                    setError("");
                    setPath(d.path);
                  }}
                >
                  <span className="drive-view-bar" />
                  <span className="drive-top">
                    <span className="drive-letter">
                      <HardDrive size={16} />
                      {d.path}
                    </span>
                    <span className="drive-tags">
                      {target && (
                        <span className="micro-tag target">
                          {t("目标", "Next")}
                        </span>
                      )}
                      {viewing && (
                        <span className="micro-tag viewing">
                          {t("当前", "View")}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="drive-meta num">
                    <span>
                      {fmt(d.free)} {t("可用", "free")}
                    </span>
                    <span>{pct(used)}</span>
                  </span>
                  <span className="drive-meter">
                    <i style={{ transform: "scaleX(" + used + ")" }} />
                  </span>
                </button>
              );
            })}
          </div>
          <div className="rail-legend">
            <div className="legend-row">
              <i className="legend-swatch-box" />
              {t("蓝框　下次扫描目标", "Blue box · next scan")}
            </div>
            <div className="legend-row">
              <i className="legend-swatch-bar" />
              {t("光条　当前结果卷", "Left bar · current volume")}
            </div>
          </div>
          <div className="rail-spacer" />
          <div className="rail-footer">
            <div className="env-badge">
              {admin ? <ShieldCheck size={15} /> : <i className="env-dot" />}
              {admin
                ? t("管理员扫描 · 只读", "Admin scans · Read only")
                : t("本地只读", "Local · Read only")}
            </div>
            {admin === false && (
              <button
                className="admin-launch"
                type="button"
                disabled={busy || requesting}
                aria-busy={requesting}
                onClick={enableAdmin}
                title={
                  busy
                    ? t("请等待扫描完成", "Wait for the scan to finish")
                    : t(
                        "通过 Windows UAC 授权，本次会话的后续扫描将使用管理员权限",
                        "Use Windows UAC for future scans in this session.",
                      )
                }
              >
                <ShieldPlus size={15} aria-hidden="true" />
                {requesting
                  ? t("等待授权…", "Waiting…")
                  : t("启用管理员扫描", "Enable admin scans")}
              </button>
            )}
            <div className="env-note" role="status">
              {adminNote === "cancel"
                ? t("已取消，当前权限未变", "Cancelled. Access unchanged.")
                : adminNote === "enabled"
                  ? t(
                      "后续扫描生效，关闭应用后失效",
                      "Applies to new scans until exit.",
                    )
                  : adminNote === "disconnected"
                    ? t(
                        "连接已断开，请重新授权",
                        "Disconnected. Authorize again.",
                      )
                    : adminNote === "failed"
                      ? t(
                          "启动失败，请检查系统权限",
                          "Launch failed. Check permissions.",
                        )
                      : adminNote === "release"
                        ? t(
                            "请使用正式构建申请权限",
                            "Use a release build to elevate.",
                          )
                        : adminNote === "unknown"
                          ? t("无法确认当前权限", "Access level unavailable.")
                          : t(
                              "不读取或修改文件内容",
                              "No file content reads or edits",
                            )}
            </div>
          </div>
        </aside>
        <main className="main">
          <header className="topbar" data-tauri-drag-region="">
            <div className="topbar-left">
              <span className="kbd-hint">
                <span className="kbd">Ctrl</span>
                <span className="kbd">L</span>
                {t("聚焦路径", "Path")}
              </span>
            </div>
            <form
              className="command-island"
              onSubmit={(e) => {
                e.preventDefault();
                run();
              }}
            >
              <Folder size={15} className="cmd-icon" />
              <input
                readOnly={busy}
                title={path}
                className="cmd-input"
                ref={address}
                value={path}
                spellCheck={false}
                aria-keyshortcuts="Control+L"
                aria-label={t("扫描路径", "Target path")}
                placeholder={t("输入完整路径", "Enter full path")}
                onChange={(e) => {
                  setPath(e.target.value);
                  setError("");
                }}
              />
              <Switch
                name={t("扫描方式", "Scan mode")}
                labels={[t("普通", "Normal"), t("快速树", "Fast tree")]}
                value={fast}
                change={setFast}
                disabled={busy}
              />
              <ScanButton
                t={t}
                busy={busy}
                waiting={waiting}
                disabled={requesting || waiting || (!busy && !path.trim())}
              />
              {busy && (
                <div
                  className={
                    "cmd-progress active" + (waiting ? " canceling" : "")
                  }
                  aria-hidden="true"
                >
                  <div className="cmd-progress-fill" />
                </div>
              )}
            </form>
            <div className="topbar-right" data-tauri-drag-region="">
              <Switch
                name={t("语言", "Language")}
                labels={["中", "EN"]}
                value={lang}
                change={setLang}
              />
              <Daylight dark={dark} change={setDark} t={t} />
              <WindowControls t={t} />
            </div>
          </header>
          {(!preview || error || fast === 1) && (
            <div className="status-slot" role="status">
              {note && (
                <div
                  className={
                    "status-pill" + (error || fallback || !busy ? " amber" : "")
                  }
                >
                  <i className="status-dot" />
                  <span className="status-pill-text" title={note}>
                    {note}
                  </span>
                  {error ? (
                    <button
                      aria-label={t("关闭", "Close")}
                      onClick={() => setError("")}
                    >
                      <X size={13} />
                    </button>
                  ) : (
                    <button
                      className="status-pill-cta"
                      onClick={() => setTab(0)}
                    >
                      {t("诊断详情", "Details")}
                    </button>
                  )}
                </div>
              )}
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
            <div className="canvas-inner">
              {preview ? (
                <Overview
                  drive={drive}
                  path={path}
                  t={t}
                  select={(value) => {
                    setPath(value);
                    setError("");
                  }}
                  focus={() => {
                    address.current?.focus();
                    address.current?.select();
                  }}
                />
              ) : (
                <>
                  <section className="hero">
                    <div className="crumb-bar">
                      <nav ref={crumbs} className="breadcrumbs">
                        <button
                          className="up-btn"
                          title="Alt + ↑"
                          disabled={!here?.id}
                          onClick={() => here && go(here.parent)}
                        >
                          <ChevronLeft size={15} />
                        </button>
                        {page ? (
                          page.crumbs.map((c, i) => (
                            <Fragment key={c.id}>
                              {i > 0 && <span className="crumb-sep">/</span>}
                              <button
                                className={
                                  "crumb" + (c.id === id ? " current" : "")
                                }
                                aria-current={
                                  c.id === id ? "location" : undefined
                                }
                                onClick={() => go(c.id)}
                                title={c.name}
                              >
                                {c.name}
                              </button>
                            </Fragment>
                          ))
                        ) : (
                          <span className="crumb current">
                            {root || path || "—"}
                          </span>
                        )}
                      </nav>
                      {page && !busy && !loading && <CloudPanel key={page.token} page={page} en={!!lang} />}
                      <span className="state-meta">
                        {stats
                          ? t("耗时 ", "Elapsed ") +
                            (stats.elapsed / 1000).toFixed(2) +
                            " s"
                          : busy
                            ? t("正在扫描…", "Scanning…")
                            : t("正在汇总…", "Loading…")}
                      </span>
                    </div>
                    <div className="hero-metrics">
                      <div className="metric-primary-group">
                        <div className="metric-block">
                          <div className="metric-label">
                            {t("实际分配空间", "Allocated space")}
                            <button
                              aria-label={t("统计口径", "Accounting rules")}
                              ref={helpButton}
                              className="help-btn"
                              aria-haspopup="dialog"
                              aria-expanded={help}
                              onClick={() => {
                                origin.current = helpButton.current;
                                reset();
                                setHelp(true);
                              }}
                            >
                              ?
                            </button>
                          </div>
                          <Metric n={allocated} big />
                        </div>
                        <div className="metric-block">
                          <div className="metric-label">
                            {t("逻辑长度", "Logical size")}
                          </div>
                          <Metric n={logical} />
                          <div className="metric-delta">
                            {busy
                              ? t("实时统计中", "Live totals")
                              : diff
                                ? t("逻辑长度与分配相差 ", "Difference ") +
                                  fmt(Math.abs(diff))
                                : t(
                                    "实际分配与逻辑长度一致",
                                    "Same as allocation",
                                  )}
                          </div>
                        </div>
                      </div>
                      <div className="hero-pills">
                        {stats && (
                          <button
                            className="stat-chip"
                            onClick={() => setTab(0)}
                          >
                            {t("总目录", "All folders")}{" "}
                            {stats.folders.toLocaleString()}
                          </button>
                        )}
                        {stats && (
                          <button
                            className="stat-chip"
                            onClick={() => setTab(0)}
                          >
                            {(here?.files ?? stats.files).toLocaleString()}{" "}
                            {t("文件", "files")}
                          </button>
                        )}
                        {chips.map(([n, cls, label, index]) =>
                          n > 0 ? (
                            <button
                              key={cls}
                              className={"stat-chip " + cls}
                              title={t("本次扫描合计", "Scan total")}
                              onClick={() => setTab(index)}
                            >
                              <i className="dot" />
                              {label} {n}
                            </button>
                          ) : null,
                        )}
                      </div>
                    </div>
                  </section>

                  {page && (
                    <>
                      <div
                        className="viz-switch"
                        role="group"
                        aria-label={t("分布视图", "Usage view")}
                      >
                        {(
                          [
                            ["orbit", t("轨道星图", "Orbit map")],
                            ["ring", t("环图", "Ring")],
                          ] as const
                        ).map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            aria-pressed={viz === value}
                            onClick={() => {
                              reset();
                              setViz(value);
                              localStorage.viz = value;
                            }}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {viz === "orbit" ? orbit : distribution}
                    </>
                  )}
                  {page && (
                    <section className="list-toolbar">
                      <div
                        className={
                          "search-wrap" +
                          (filter ? " has-filter" : "") +
                          (loading && filter ? " is-searching" : "")
                        }
                      >
                        <Search size={15} />
                        <input
                          ref={search}
                          disabled={!page}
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
                            className="search-clear show"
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
                        disabled={!page}
                        change={(n) => {
                          setKind(n);
                          setOffset(0);
                        }}
                      />
                    </section>
                  )}
                  <section aria-busy={loading} className="stream-wrap">
                    {page && (
                      <table
                        className="stream-table"
                        aria-label={t("目录条目", "Directory entries")}
                      >
                        <thead>
                          <tr>
                            <th
                              className="col-name"
                              aria-sort={sortOrder("name")}
                            >
                              {head("name", t("名称", "Name"))}
                            </th>
                            <th className="col-share">
                              {t("占目录比", "Share")}
                            </th>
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
                              {t("状态 / 文件", "Status / Files")}
                            </th>
                          </tr>
                        </thead>
                        {body}
                      </table>
                    )}
                    {!rows.length && (
                      <div className="empty-state">
                        {busy ? (
                          <div
                            className={
                              "scan-activity" + (waiting ? " stopping" : "")
                            }
                            aria-hidden="true"
                          >
                            <HardDrive size={26} />
                            <svg viewBox="0 0 80 80" fill="none">
                              <circle
                                cx="40"
                                cy="40"
                                r="35"
                                stroke="var(--line)"
                                pathLength="60"
                                strokeDasharray=".2 .8"
                                strokeWidth="4"
                              />
                              <g>
                                <circle
                                  cx="40"
                                  cy="40"
                                  r="29"
                                  stroke="currentColor"
                                  strokeLinecap="round"
                                  strokeWidth="2"
                                  pathLength="100"
                                  strokeDasharray="25 75"
                                />
                                <circle
                                  cx="40"
                                  cy="69"
                                  r="3.5"
                                  fill="var(--mint)"
                                />
                              </g>
                            </svg>
                          </div>
                        ) : (
                          <HardDrive size={25} style={{ margin: "auto" }} />
                        )}
                        <p>
                          {waiting
                            ? t("正在停止扫描…", "Stopping the scan…")
                            : busy
                              ? t("正在读取目录…", "Reading directories…")
                              : !page
                                ? t("正在汇总…", "Loading…")
                                : filter || kind
                                  ? t(
                                      "当前条件下无匹配条目",
                                      "No matching items",
                                    )
                                  : t("没有可显示的条目", "No items to show")}
                        </p>
                        {page && (filter || kind) ? (
                          <button className="ghost-btn" onClick={clear}>
                            {t("清除筛选条件", "Reset filters")}
                          </button>
                        ) : null}
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>
          </div>
          {!preview && page && (
            <div className="dock-wrap">
              <div className="dock">
                <button
                  aria-label={t("首页", "First")}
                  className="dock-btn"
                  disabled={!offset}
                  onClick={() => turn(0)}
                >
                  <ChevronsLeft size={15} />
                </button>
                <button
                  aria-label={t("上一页", "Previous")}
                  className="dock-btn"
                  disabled={!offset}
                  onClick={() => turn(offset - 100)}
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="dock-page num">
                  {offset / 100 + 1} / {max / 100 + 1}
                </span>
                <button
                  aria-label={t("下一页", "Next")}
                  className="dock-btn"
                  disabled={offset >= max}
                  onClick={() => turn(offset + 100)}
                >
                  <ChevronRight size={15} />
                </button>
                <button
                  aria-label={t("末页", "Last")}
                  className="dock-btn"
                  disabled={offset >= max}
                  onClick={() => turn(max)}
                >
                  <ChevronsRight size={15} />
                </button>
                <span className="dock-sep" />
                <span aria-live="polite" className="dock-meta num">
                  {rows.length ? offset + 1 + "–" + (offset + rows.length) : 0}{" "}
                  / {page?.total ?? 0} {t("项", "items")}
                </span>
                <span className="dock-sep" />
                <button
                  className={
                    "dock-mode-btn" + (fallback || indexed ? " is-amber" : "")
                  }
                  onClick={() => setTab(0)}
                >
                  <i className="m-dot" />
                  {mode}
                </button>
              </div>
            </div>
          )}
        </main>
      </div>
      {launching && !reduced && <Launch target={mark} finish={finishLaunch} />}
      {!preview && !help && !modal && !loading && tip}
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
        <ul>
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
          <h3>{t("扫描诊断与模式状态", "Scan diagnostics")}</h3>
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
            <div
              className={"diag-card" + (fallback || indexed ? " amber" : "")}
            >
              <div className="diag-card-title">{mode}</div>
              <p>
                {fallback
                  ? t(
                      "索引不可用，已切换到普通扫描。请检查卷格式、路径和读取权限。",
                      "Index unavailable. Check the volume format, path and permissions.",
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
