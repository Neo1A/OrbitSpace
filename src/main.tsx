import {useState,useEffect,useRef} from "react"
import {createRoot} from "react-dom/client"
import {invoke} from "@tauri-apps/api/core"
import {listen} from "@tauri-apps/api/event"
import {Orbit,HardDrive,Folder,File,Search,ArrowRight,ChevronRight,ShieldCheck,Square,RefreshCw,ScanLine,ChevronLeft} from "lucide-react"
import "./style.css"
type Disk={path:string,total:number,free:number}
type Stats={files:number,folders:number,logical:number,allocated:number,estimated:number,aliases:number,verified:number,batched:number,indexed_dirs:number,elapsed:number,mode:string,skipped:number,errors:number,examples:string[]}
type Row={id:number,name:string,folder:boolean,logical:number,allocated:number,files:number}
type Page={here:Row,items:Row[],crumbs:Row[],total:number}
const palette=["#2764ed","#10ae98","#ffae5a","#9369ef","#e87994","#62b9ed","#bbc8db"]
const fmt=(n:number)=>{const k=Math.min(5,Math.max(0,Math.floor(Math.log2(n||1)/10)));return (n/1024**k).toLocaleString("zh-CN",{maximumFractionDigits:2})+" "+["B","KB","MB","GB","TB","PB"][k]}
function App(){
 const [drives,setDrives]=useState<Disk[]>([]),[path,setPath]=useState(""),[busy,setBusy]=useState(false),[bulk,setBulk]=useState(false)
 const [stats,setStats]=useState<Stats>(),[error,setError]=useState(""),[data,setData]=useState<Page>(),[query,setQuery]=useState(""),[id,setId]=useState(0),[offset,setOffset]=useState(0),[revision,bump]=useState(0)
 const active=useRef(false)
 function refresh(){invoke<Disk[]>("disks").then(d=>{setDrives(d);setPath(p=>p||d[0]?.path||"")}).catch(e=>setError(String(e)))}
 useEffect(()=>{refresh();const sub=listen<Stats>("progress",e=>{if(active.current)setStats(e.payload)});return()=>{sub.then(off=>off())}},[])
 function go(n:number){setQuery("");setOffset(0);setId(n)}
 useEffect(()=>{
 if(!revision||busy)return
 let valid=true
 const timer=setTimeout(()=>invoke<Page>("page",{id,offset,filter:query}).then(d=>{if(valid)setData(d)}).catch(e=>{if(valid)setError(String(e))}),query?180:0)
 return()=>{valid=false;clearTimeout(timer)}
 },[revision,id,offset,query,busy])
 async function run(){
 if(active.current||!path)return
 active.current=true;setBusy(true);setStats(undefined);setData(undefined);setError("");bump(0);go(0)
 try{setStats(await invoke<Stats>("start",{path,bulk}));bump(x=>x+1)}
 catch(e){setStats(undefined);setError(String(e))}
 finally{active.current=false;setBusy(false)}
 }
 const selected=drives.find(d=>d.path===path)
 const segments=data?.items.slice(0,6)??[]
 const total=data?.here.allocated??0
 const other=total-segments.reduce((v,r)=>v+r.allocated,0)
 return <div className="shell">
 <aside><h2><Orbit size={29}/> OrbitSpace</h2>
 <div className="cap">本机磁盘<button aria-label="刷新磁盘" onClick={refresh}><RefreshCw size={14}/></button></div>
 {drives.map(d=><button disabled={busy} key={d.path} className={'disk '+(d.path===path?'chosen':'')} onClick={()=>setPath(d.path)}>
 <strong><HardDrive size={18}/>{d.path}</strong><meter value={d.total-d.free} max={d.total||1}/><small>{fmt(d.free)} 可用 / {fmt(d.total)}</small></button>)}
 <footer><ShieldCheck size={17}/> 本地只读分析</footer></aside>
 <main><header><h1>空间分析</h1><small>ORBITSPACE　/　01</small></header>
 <form onSubmit={e=>{e.preventDefault();run()}}><Folder size={19}/><input aria-label="扫描路径" disabled={busy} placeholder="输入磁盘或目录的完整路径" value={path} onChange={e=>setPath(e.target.value)}/>
 {busy?<button key="stop" type="button" className="primary" onClick={()=>invoke("cancel")}><Square size={14}/>取消</button>:<button key="run" disabled={!path} className="primary"><ScanLine size={17}/>开始扫描</button>}</form>
 <label><input type="checkbox" disabled={busy} checked={bulk} onChange={e=>setBulk(e.target.checked)}/>NTFS 快速树（实验性，仅卷根目录，索引可能滞后）</label>
 {error&&<p role="alert">{error}</p>}
 {!stats&&!busy&&<section className="welcome"><div className="ring" style={{background:'conic-gradient(#2764ed '+(selected?.total?100*(1-selected.free/selected.total):0)+'%,#eaf0fc 0)'}}><div><HardDrive size={30}/>{selected?.path||"目录"}</div></div>
 <article><small>扫描前预览</small><h2>{selected?fmt(selected.free)+" 可用":"分析一个目录"}</h2><p>{selected?"磁盘总容量 "+fmt(selected.total):"输入完整路径后开始扫描"}<br/>按实际占用排序，硬链接只计一次。<br/>自动跳过重解析点，扫描不会修改文件。</p><button className="link" disabled={!path} onClick={run}>分析所选位置 <ArrowRight size={16}/></button></article></section>}
 {busy&&<div className="loading">扫描中 · {stats?.mode??"准备目录"}<progress/></div>}
 {stats&&<><div className="metrics">{[["磁盘占用"+(stats.estimated?" · 含估算":""),fmt(stats.allocated)],["逻辑大小",fmt(stats.logical)],["文件",stats.files.toLocaleString()],["目录",stats.folders.toLocaleString()]].map(([k,v])=><div key={k}><small>{k}</small><b>{v}</b></div>)}</div>
 <details><summary>{stats.mode} · {(stats.elapsed/1000).toFixed(1)} 秒　跳过 {stats.skipped}　错误 {stats.errors}　估算 {stats.estimated}</summary>
 重复硬链接 {stats.aliases}　批量读取 {stats.batched}　索引命中 {stats.verified}　快速目录 {stats.indexed_dirs}　元数据不可用时用逻辑长度估算。{stats.examples.map((x,i)=><div key={i}>{x}</div>)}</details></>}
 {data&&!busy&&<section className="results">
 <div className="crumbs">{data.crumbs.map(r=><button key={r.id} onClick={()=>go(r.id)}>{r.name}<ChevronRight size={14}/></button>)}</div>
 <div className="bar">{[...segments.map(s=>s.allocated),other].map((size,i)=><div key={i} title={(segments[i]?.name??"其他")+" · "+fmt(size)} style={{background:palette[i],width:100*size/(total||1)+"%"}}/>)}</div>
 <div className="tools"><b>{fmt(total)}</b><div><Search size={16}/><input value={query} onChange={e=>{setQuery(e.target.value);setOffset(0)}} placeholder="筛选当前目录"/></div></div>
 <div className="row title"><span>名称</span><span>文件数</span><span>逻辑大小</span><span>占用 ↓</span></div>
 {data.items.map((r,i)=><button className="row" key={r.id} disabled={!r.folder} onClick={()=>go(r.id)}><span title={r.name}>{r.folder?<Folder size={17} color={palette[Math.min(6,i)]}/>:<File size={17} color={palette[Math.min(6,i)]}/>}<em>{r.name}</em></span><span>{r.files}</span><span>{fmt(r.logical)}</span><strong>{fmt(r.allocated)}</strong></button>)}
 <div className="pager"><button disabled={!offset} onClick={()=>setOffset(offset-100)}><ChevronLeft/></button>{data.total?offset+1:0} – {offset+data.items.length} / {data.total}<button disabled={offset+100>=data.total} onClick={()=>setOffset(offset+100)}><ChevronRight/></button></div>
 </section>}
 </main></div>
}
createRoot(document.getElementById("root")!).render(<App/>)

