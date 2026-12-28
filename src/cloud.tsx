import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { Cloud, X } from "lucide-react";
import type { Page } from "./ui";
import "./cloud.css";

type Candidate = { id: number; software: string; zone: string; signal: string };
type Preview = { rows: Candidate[]; origin: string; user: string | null; consent: number };
type Answer = { revision: number; cached: boolean; advice: { risk: string; explanation: string; matched: boolean } };
const labels: Record<string, string> = {
  app_data:"应用数据", project:"项目目录", system:"系统目录", dependency:"依赖",
  temporary:"临时数据", build:"构建输出", logs:"日志", cache:"缓存", other:"未识别软件",
  protected:"禁止清理", review:"人工核实", app_managed:"通过应用管理", unknown:"未命中",
};

export function CloudPanel({page,en}:{page:Page;en:boolean}) {
  const t = (zh:string, english:string) => en ? english : zh;
  const label = (key:string) => en ? key.replaceAll("_"," ") : labels[key] || key;
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview,setPreview] = useState<Preview>();
  const [selected,setSelected] = useState(-1);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [otp,setOtp] = useState(false);
  const [answer,setAnswer] = useState<Answer>();
  const [reported,setReported] = useState(false);
  const [confirmFeedback,setConfirmFeedback] = useState(false);
  const choice = preview?.rows.find(r=>r.id===selected);
  const names = new Map([page.here,...page.items].map(r=>[r.id,r.name]));
  const token = page.token;
  function reset(){
    setAnswer(undefined); setReported(false); setConfirmFeedback(false); setMessage("");
  }
  async function prepare(){
    const p = await invoke<Preview>("cloud_preview",{token});
    setPreview(p);
    setSelected(previous=>p.rows.some(r=>r.id===previous)?previous:p.rows[0]?.id??-1);
  }
  async function run(work:()=>Promise<void>){
    if(busy)return;
    setBusy(true); setMessage("");
    try { await work() }
    catch(e){
      const key=String(e);
      const errors:Record<string,string>={
        setup:t("请先在企业网页完成双因素绑定。","Set up two-factor authentication in the Enterprise web app first."),
        auth:t("登录未完成或会话失效，请重新登录。","Sign in again to continue."),
        admin:t("请使用普通权限启动主程序，仍可使用管理员辅助扫描。","Launch the main app without elevation."),
        stale:t("扫描内容已变化，请重新打开目录建议。","The report changed. Reopen suggestions."),
        invalid:t("响应与分类协议不符，保留本地判断。","Invalid response. Local results retained."),
        changed:t("知识库已更新，请重新核对。","Rules changed. Check again."),
        limit:t("请求过于频繁，请稍后再试。","Too many requests. Try later."),
        busy:t("上次请求尚未结束，请稍后再试。","A request is already in progress."),
      };
      setOtp(false); reset();
      try { await prepare() } catch { setPreview(undefined) }
      setMessage(errors[key] || t("无法连接 Enterprise，仍可使用本地扫描。","Enterprise unavailable. Local scanning remains available."));
    } finally { setBusy(false) }
  }
  function open(){
    reset(); setPreview(undefined); setOtp(false);
    dialog.current?.showModal();
    void run(prepare);
  }
  function submit(feedback:boolean){
    if(!preview || !choice)return;
    void run(async()=>{
      const response=await invoke<Answer | boolean>("cloud_send",{id:choice.id,token,consent:preview.consent,feedback});
      setPreview({...preview,consent:preview.consent+1});
      if(typeof response==="boolean"){setReported(true);setConfirmFeedback(false)}
      else {setAnswer(response);setReported(false)}
    });
  }
  return <>
    <button className="cloud-open" onClick={open}><Cloud size={15}/>{t("目录建议","Suggestions")}</button>
    {createPortal(<dialog className="cloud-panel" ref={dialog} aria-labelledby="cloud-heading"
      onCancel={e=>{if(busy)e.preventDefault()}} onClose={()=>{setOtp(false);setPreview(undefined);reset()}}>
      <header><strong id="cloud-heading">{t("目录建议","Directory suggestions")}</strong>
        <button disabled={busy} onClick={()=>dialog.current?.close()} aria-label={t("关闭","Close")}><X size={18}/></button>
      </header>
      {preview && <>
        <div className="cloud-site">Enterprise · {preview.origin}</div>
        {choice ? <>
          <label>{t("当前目录及本页候选项 · 仅本机显示","Current folder and page · local only")}
            <select disabled={busy} value={selected} onChange={e=>{setSelected(Number(e.target.value));reset()}}>
              {preview.rows.map(r=><option key={r.id} value={r.id}>{names.get(r.id)}</option>)}
            </select>
          </label>
          <section>
            <small>{t("本地识别","Local match")}</small>
            <b>{[choice.software,choice.zone,choice.signal].map(label).join(" · ")}</b>
            <p>{choice.zone==="system"||choice.software==="rust"?t("本地保护 · 请勿手动清理","Protected locally · do not delete"):
              t("请先核实用途，目录占用不代表可释放空间。","Verify its purpose. Occupied space may not be reclaimable.")}</p>
          </section>
          <p>{t("仅在确认后核对下列特征。软件代号可能透露使用的软件。路径、文件名及内容不会发送。","Confirm to check these features. Codes may reveal installed apps. Paths, names and contents stay local.")}</p>
          <code>{[choice.software,choice.zone,choice.signal].join(" / ")} · windows · v2 · ref 1</code>
        </>:<p>{t("本页没有可核对目录。进入应用缓存或开发项目目录后再试。","No candidates here. Try an application cache or project folder.")}</p>}
        {preview.user ? <>
          <div className="cloud-actions"><span>{preview.user}</span>
            <button disabled={busy} onClick={()=>void run(async()=>{await invoke("cloud_logout",{clearOnly:true});reset();await prepare();setMessage(t("分类缓存已清除","Cache cleared"))})}>{t("清缓存","Clear cache")}</button>
            <button disabled={busy} onClick={()=>void run(async()=>{await invoke("cloud_logout",{clearOnly:false});reset();await prepare()})}>{t("退出并停用","Sign out")}</button>
          </div>
          {choice && !answer && <button className="primary" disabled={busy} onClick={()=>submit(false)}>{t("确认核对本项","Confirm check")}</button>}
          {answer && <section>
            <small>Enterprise · v{answer.revision} {answer.cached && t(" · 内存缓存"," · cached")}</small>
            <b>{label(answer.advice.risk)}</b>
            <p>{answer.advice.explanation || t("未找到启用的规则，保留本地判断。","No active rule. Local assessment retained.")}</p>
            {!answer.advice.matched && (reported ? <p>{t("已提交人工审核","Submitted for review")}</p> :
              confirmFeedback ? <>
                <p>{t("仅提交上方三项特征用于人工审核，不附加本地目录信息。","Submit only the three feature codes for human review?")}</p>
                <button disabled={busy} onClick={()=>setConfirmFeedback(false)}>{t("取消","Cancel")}</button>
                <button disabled={busy} onClick={()=>submit(true)}>{t("确认提交反馈","Confirm feedback")}</button>
              </> : <button disabled={busy} onClick={()=>setConfirmFeedback(true)}>{t("反馈未知特征","Report unknown feature")}</button>)}
          </section>}
        </> : choice && <form onSubmit={e=>{
          e.preventDefault();
          const form=e.currentTarget;
          const args=Object.fromEntries(new FormData(form));
          form.reset();
          void run(async()=>{
            const result=await invoke<{otp:boolean}>("cloud_login",{user:"",password:"",otp:"",...args});
            setOtp(result.otp);
            if(!result.otp)await prepare();
          });
        }}>
          <p>{t("可选登录 · 会话仅在本次运行中保留，登录不会提交目录。","Optional session-only sign-in. No directory is sent on login.")}</p>
          {otp ? <input required name="otp" autoComplete="one-time-code" placeholder={t("动态验证码","One-time code")}/> :
            <><input required name="user" autoComplete="off" placeholder={t("企业账号","Account")}/>
            <input required type="password" name="password" autoComplete="off" placeholder={t("密码","Password")}/></>}
          <button className="primary" disabled={busy}>{otp?t("验证","Verify"):t("登录 Enterprise","Sign in to Enterprise")}</button>
        </form>}
      </>}
      <div role="status">{busy?t("正在处理…","Working…"):message}</div>
    </dialog>,document.body)}
  </>
}
