import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronDown,
  Download,
  FileText,
  Globe,
  HardDrive,
  Image,
  Monitor,
  ShieldCheck,
  ShieldPlus,
} from "lucide-react";
import { Daylight, RefreshDrives } from "./controls";
import { OrbitMark } from "./launch";
import type { Disk, T } from "./ui";
import type { useAdmin, useDisks } from "./scan-hooks";
import { fmt, pct } from "./usage";

type Props = Pick<
  ReturnType<typeof useDisks>,
  "disks" | "refresh" | "refreshing" | "refreshed"
> &
  ReturnType<typeof useAdmin> & {
    t: T;
    drive?: Disk;
    location: string;
    select: (path: string) => void;
    busy: boolean;
    dark: boolean;
    changeTheme: (dark: boolean) => void;
    lang: number;
    changeLanguage: (lang: number) => void;
    hidden: boolean;
  };

export function Sidebar({
  t,
  drive,
  location,
  select,
  busy,
  admin,
  adminNote,
  requesting,
  enableAdmin,
  disks,
  refresh,
  refreshing,
  refreshed,
  dark,
  changeTheme,
  lang,
  changeLanguage,
  hidden,
}: Props) {
  const [shortcuts, setShortcuts] = useState<string[]>([]);
  useEffect(() => {
    invoke<string[]>("shortcuts")
      .then(setShortcuts)
      .catch(() => setShortcuts([]));
  }, []);
  const labels = [
    t("下载", "Downloads"),
    t("桌面", "Desktop"),
    t("文档", "Documents"),
    t("图片", "Pictures"),
  ];
  const notes = {
    cancel: t("已取消授权", "Access unchanged"),
    enabled: t("后续扫描生效，关闭应用后失效", "Applies until exit."),
    disconnected: t("连接已断开，请重新授权", "Disconnected. Authorize again."),
    failed: t(
      "启动失败，请检查系统权限",
      "Could not start. Check permissions.",
    ),
    release: t("请使用正式构建申请权限", "Use a release build to elevate."),
    unknown: t("无法确认当前权限", "Access level unavailable."),
  };
  const shortcut = shortcuts.findIndex(
    (p) => p && p.toLowerCase() === location.toLowerCase(),
  );
  return (
    <aside
      id="sidebar"
      className="rail"
      hidden={hidden}
      aria-label={t("扫描位置", "Scan locations")}
    >
      <div className="brand" data-tauri-drag-region="">
        <span className="brand-mark">
          <OrbitMark />
        </span>
        OrbitSpace
      </div>
      <div className="rail-scroll">
        <div className="rail-head">
          <h2>{t("磁盘", "Drives")}</h2>
          <RefreshDrives
            refresh={() => refresh(true)}
            refreshing={refreshing}
            success={refreshed}
            t={t}
          />
        </div>
        {disks.map((d) => {
          const used = d.total ? 1 - d.free / d.total : 0;
          const active = drive === d && shortcut < 0;
          return (
            <button
              key={d.path}
              className="drive-item"
              aria-pressed={active}
              disabled={busy}
              onClick={() => select(d.path)}
              title={d.path + " · " + pct(used) + " " + t("已用", "used")}
            >
              <HardDrive size={18} />
              <span className="drive-info">
                <span className="drive-label">
                  <b>{d.path}</b>
                  <span>
                    {fmt(d.free)} {t("可用", "free")}
                  </span>
                </span>
                <span className="drive-meter">
                  <i style={{ width: used * 100 + "%" }} />
                </span>
              </span>
            </button>
          );
        })}
        {!disks.length && (
          <p className="rail-empty">
            {refreshing
              ? t("正在读取…", "Reading…")
              : t("未发现可用磁盘", "No drives found")}
          </p>
        )}
        {shortcuts.some(Boolean) && (
          <>
            <div className="rail-head">
              <h2>{t("常用位置", "Favorites")}</h2>
            </div>
            {[Download, Monitor, FileText, Image].map(
              (Icon, i) =>
                shortcuts[i] && (
                  <button
                    key={i}
                    className="location"
                    aria-pressed={shortcut === i}
                    disabled={busy}
                    onClick={() => select(shortcuts[i])}
                    title={shortcuts[i]}
                  >
                    <Icon size={17} />
                    {labels[i]}
                  </button>
                ),
            )}
          </>
        )}
      </div>
      <div className="rail-footer">
        {admin ? (
          <div className="admin-status">
            <ShieldCheck size={17} />
            {t("管理员扫描", "Admin scans")}
          </div>
        ) : (
          admin === false && (
            <button
              className="admin-launch"
              disabled={busy || requesting}
              aria-busy={requesting}
              onClick={enableAdmin}
              title={t(
                "通过 Windows UAC 授权，仅对本次会话的后续扫描生效",
                "Authorize future scans in this session via Windows UAC",
              )}
            >
              <ShieldPlus size={17} />
              {requesting
                ? t("等待授权…", "Waiting…")
                : t("启用管理员扫描", "Enable admin scans")}
            </button>
          )
        )}
        <div className="env-note" role="status">
          {adminNote && notes[adminNote]}
        </div>
        <div className="preferences">
          <label className="language">
            <Globe size={15} />
            {lang ? "English" : "简体中文"}
            <ChevronDown size={12} />
            <select
              aria-label={t("语言", "Language")}
              value={lang}
              onChange={(e) => changeLanguage(+e.target.value)}
            >
              <option value={0}>简体中文</option>
              <option value={1}>English</option>
            </select>
          </label>
          <Daylight dark={dark} change={changeTheme} t={t} />
        </div>
      </div>
    </aside>
  );
}
