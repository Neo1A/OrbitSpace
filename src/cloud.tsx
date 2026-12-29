import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Page, T } from "./ui";
import "./cloud.css";

type Candidate = { id: number; software: string; zone: string; signal: string };
type Preview = {
  rows: Candidate[];
  origin: string;
  user: string | null;
  consent: number;
};
type Answer = {
  revision: number;
  cached: boolean;
  advice: { risk: string; explanation: string; matched: boolean };
};
const labels: Record<string, string> = {
  app_data: "应用数据",
  project: "项目目录",
  system: "系统目录",
  dependency: "依赖",
  temporary: "临时数据",
  build: "构建输出",
  logs: "日志",
  cache: "缓存",
  other: "未识别软件",
  protected: "禁止清理",
  review: "人工核实",
  app_managed: "通过应用管理",
  unknown: "未命中",
};

export function CloudPanel({ page, t }: { page: Page; t: T }) {
  const label = (key: string) =>
    t(labels[key] || key, key.replaceAll("_", " "));
  const active = useRef(false);
  const consent = useRef<number | undefined>(undefined);
  const [preview, setPreview] = useState<Preview>();
  const [selected, setSelected] = useState<number[]>([]);
  const [stage, setStage] = useState<{
    request: unknown;
    consent: number;
    feedback: boolean;
  }>();
  const [answers, setAnswers] = useState<Record<number, Answer | null>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [otp, setOtp] = useState(false);
  const names = new Map([page.here, ...page.items].map((r) => [r.id, r.name]));
  const token = page.token;
  function reset() {
    setStage(undefined);
    setAnswers({});
    setMessage("");
  }
  async function prepare() {
    if (!active.current) return;
    const p = await invoke<Preview>("cloud_preview", { token });
    if (!active.current) return;
    consent.current = p.consent;
    setPreview(p);
    setSelected(p.rows.slice(0, 1).map((r) => r.id));
  }
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await work();
    } catch (e) {
      if (!active.current) return;
      const key = String(e);
      const errors: Record<string, string> = {
        setup: t(
          "请先在企业网页完成双因素绑定。",
          "Set up two-factor authentication in the Enterprise web app first.",
        ),
        auth: t(
          "登录未完成或会话失效，请重新登录。",
          "Sign in again to continue.",
        ),
        admin: t(
          "请使用普通权限启动主程序，仍可使用管理员辅助扫描。",
          "Launch the main app without elevation.",
        ),
        stale: t(
          "扫描内容已变化，请重新打开目录建议。",
          "The report changed. Reopen suggestions.",
        ),
        invalid: t(
          "响应与分类协议不符，保留本地判断。",
          "Invalid response. Local results retained.",
        ),
        changed: t("知识库已更新，请重新核对。", "Rules changed. Check again."),
        limit: t("请求过于频繁，请稍后再试。", "Too many requests. Try later."),
        busy: t(
          "上次请求尚未结束，请稍后再试。",
          "A request is already in progress.",
        ),
      };
      setOtp(false);
      reset();
      try {
        await prepare();
      } catch {
        setPreview(undefined);
      }
      setMessage(
        errors[key] ||
          t(
            "无法连接 Enterprise，仍可使用本地扫描。",
            "Enterprise unavailable. Local scanning remains available.",
          ),
      );
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    active.current = true;
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed) void run(prepare);
    });
    return () => {
      disposed = true;
      active.current = false;
      if (consent.current !== undefined)
        void invoke("cloud_cancel", { token, consent: consent.current }).catch(
          () => {},
        );
    };
  }, [token]);
  function review(ids: number[], feedback = false) {
    if (!preview) return;
    void run(async () => {
      const next = await invoke<{ request: unknown; consent: number }>(
        "cloud_stage",
        { token, consent: preview.consent, ids, feedback },
      );
      if (!active.current) {
        await invoke("cloud_cancel", { token, consent: next.consent });
        return;
      }
      consent.current = next.consent;
      setStage({ ...next, feedback });
      setPreview({ ...preview, consent: next.consent });
    });
  }
  function submit() {
    if (!stage || !preview) return;
    void run(async () => {
      const response = await invoke<Record<number, Answer | null> | true>(
        "cloud_send",
        { token, consent: stage.consent },
      );
      consent.current = stage.consent + 1;
      setPreview({ ...preview, consent: stage.consent + 1 });
      setStage(undefined);
      if (response === true) {
        setAnswers({});
        setMessage(t("已提交人工审核", "Submitted for review"));
      } else setAnswers(response);
    });
  }
  return (
    <section className="cloud-panel" aria-label={t("目录建议", "Suggestions")}>
      {preview && (
        <>
          <div className="cloud-site">
            <span>{preview.origin}</span>
            {preview.user && (
              <>
                <div className="cloud-actions account-tools">
                  <span>{preview.user}</span>
                  {!stage && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          reset();
                          const info = await invoke<{
                            count: number;
                            revision: number;
                          }>("cloud_check");
                          setMessage(
                            t(
                              "连接正常 · 软件代号 ",
                              "Connected · Software codes ",
                            ) +
                              info.count +
                              (info.revision
                                ? t(" · 上次查询版本 ", " · Last query v") +
                                  info.revision
                                : "") +
                              t(" · 已清缓存", " · Cache cleared"),
                          );
                        })
                      }
                    >
                      {t("验证连接", "Check connection")}
                    </button>
                  )}
                  <button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await invoke("cloud_logout", { clearOnly: true });
                        reset();
                        await prepare();
                        setMessage(t("分类缓存已清除", "Cache cleared"));
                      })
                    }
                  >
                    {t("清缓存", "Clear cache")}
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await invoke("cloud_logout", { clearOnly: false });
                        reset();
                        await prepare();
                      })
                    }
                  >
                    {t("退出并停用", "Sign out")}
                  </button>
                </div>
              </>
            )}
          </div>
          <p>
            {t(
              "名称仅在本机显示。软件代号可能透露使用的软件。不会发送路径、文件名或内容。",
              "Names stay local. Software codes may reveal installed apps. Paths, names and contents are never sent.",
            )}
          </p>
          {preview.rows.length ? (
            <>
              <div className="cloud-actions choose-rows">
                <span>
                  {t("已选", "Selected")} {selected.length} /{" "}
                  {preview.rows.length}
                </span>
                <button
                  disabled={busy || !!stage}
                  onClick={() => {
                    reset();
                    setSelected(preview.rows.slice(0, 100).map((r) => r.id));
                  }}
                >
                  {t("全选（最多 100）", "Select up to 100")}
                </button>
                <button
                  disabled={busy || !!stage}
                  onClick={() => {
                    reset();
                    setSelected([]);
                  }}
                >
                  {t("清空", "Clear")}
                </button>
              </div>
              <div className="cloud-rows">
                {preview.rows.map((r) => {
                  const a = answers[r.id],
                    protectedHere =
                      r.zone === "system" || r.software === "rust";
                  const local = protectedHere
                    ? "protected"
                    : r.signal === "cache" &&
                        ["chrome", "edge", "firefox"].includes(r.software)
                      ? "app_managed"
                      : "review";
                  const keepLocal =
                    protectedHere ||
                    !a?.advice.matched ||
                    (local === "app_managed" && a.advice.risk === "review");
                  return (
                    <section key={r.id}>
                      <label>
                        <input
                          type="checkbox"
                          checked={selected.includes(r.id)}
                          disabled={
                            busy ||
                            !!stage ||
                            (!selected.includes(r.id) && selected.length >= 100)
                          }
                          onChange={(e) => {
                            reset();
                            setSelected(
                              e.target.checked
                                ? [...selected, r.id]
                                : selected.filter((id) => id !== r.id),
                            );
                          }}
                        />
                        {names.get(r.id)}
                      </label>
                      <small>
                        {t("本地识别", "Local")} ·{" "}
                        {[r.software, r.zone, r.signal, local]
                          .map(label)
                          .join(" / ")}
                      </small>
                      {a === null && (
                        <p>
                          {t(
                            "缺少结果，保留本地判断。",
                            "Missing result. Local assessment retained.",
                          )}
                        </p>
                      )}
                      {a && (
                        <>
                          <p>
                            Enterprise · v{a.revision}{" "}
                            {a.cached && t("内存缓存", "Memory cache")} ·{" "}
                            {label(a.advice.risk)}
                          </p>
                          <b>
                            {keepLocal
                              ? t("保留本地判断", "Local assessment retained") +
                                " · " +
                                label(local)
                              : label(a.advice.risk)}
                          </b>
                          {!keepLocal && <p>{a.advice.explanation}</p>}
                          {!a.advice.matched && (
                            <button
                              disabled={busy || !!stage}
                              onClick={() => review([r.id], true)}
                            >
                              {t("预览反馈", "Preview feedback")}
                            </button>
                          )}
                        </>
                      )}
                    </section>
                  );
                })}
              </div>
            </>
          ) : (
            <p>
              {t("本页没有可核对目录。", "No eligible folders on this page.")}
            </p>
          )}
          {preview.user ? (
            <>
              {!stage && preview.rows.length > 0 && (
                <div className="cloud-confirm">
                  <span>
                    {t("先预览，确认后才发送", "Review before sending")}
                  </span>
                  <button
                    className="primary"
                    disabled={busy || !selected.length}
                    onClick={() => review(selected)}
                  >
                    {t("预览核对内容", "Preview request")}
                  </button>
                </div>
              )}
              {stage && (
                <section className="cloud-review">
                  <b>
                    {stage.feedback
                      ? t("提交人工审核", "Send for review")
                      : t(
                          "去重后的请求 · 缓存命中时无需发送",
                          "Deduplicated request · Cached results stay local",
                        )}
                  </b>
                  <code>{JSON.stringify(stage.request)}</code>
                  <button
                    autoFocus
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        reset();
                        await prepare();
                      })
                    }
                  >
                    {t("取消", "Cancel")}
                  </button>
                  <button disabled={busy} className="primary" onClick={submit}>
                    {stage.feedback
                      ? t("确认提交反馈", "Confirm feedback")
                      : t("确认核对", "Confirm check")}
                  </button>
                </section>
              )}
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const args = Object.fromEntries(new FormData(form));
                form.reset();
                void run(async () => {
                  const result = await invoke<{ otp: boolean }>("cloud_login", {
                    user: "",
                    password: "",
                    otp: "",
                    ...args,
                  });
                  setOtp(result.otp);
                  if (!result.otp) await prepare();
                });
              }}
            >
              <p>
                {t(
                  "可选登录 · 会话仅在本次运行中保留，登录不会提交目录。",
                  "Optional session-only sign-in. No directory is sent on login.",
                )}
              </p>
              {otp ? (
                <input
                  required
                  name="otp"
                  aria-label={t("动态验证码", "One-time code")}
                  autoComplete="one-time-code"
                  placeholder={t("动态验证码", "One-time code")}
                />
              ) : (
                <>
                  <input
                    required
                    name="user"
                    aria-label={t("企业账号", "Account")}
                    autoComplete="off"
                    placeholder={t("企业账号", "Account")}
                  />
                  <input
                    required
                    type="password"
                    name="password"
                    aria-label={t("密码", "Password")}
                    autoComplete="off"
                    placeholder={t("密码", "Password")}
                  />
                </>
              )}
              <button className="primary" disabled={busy}>
                {otp
                  ? t("验证", "Verify")
                  : t("登录 Enterprise", "Sign in to Enterprise")}
              </button>
            </form>
          )}
        </>
      )}
      <div role="status">{busy ? t("正在处理…", "Working…") : message}</div>
    </section>
  );
}
