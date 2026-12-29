import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Disk, Page, Stats } from "./ui";

export function useAdmin(busy:boolean, onLost:(report:number)=>void) {
  const lost=useRef(onLost);
  useLayoutEffect(()=>{lost.current=onLost});
  const [admin, setAdmin] = useState<boolean>();
  const [requesting, setRequesting] = useState(false);
  const [adminNote, setAdminNote] = useState<
    "cancel" | "enabled" | "disconnected" | "failed" | "release" | "unknown"
  >();
  useEffect(() => {
    invoke<boolean>("is_elevated")
      .then(setAdmin)
      .catch(() => setAdminNote("unknown"));
    const disconnect = listen<number>("admin-disconnected", ({payload}) => {
      lost.current(payload);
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

  return {admin, requesting, adminNote, enableAdmin};
}

export function useDisks(onError:(e:string)=>void) {
  const [disks,setDisks]=useState<Disk[]>([]);
  const [path,setPath]=useState("");
  const [refreshed,setRefreshed]=useState(0);
  const [refreshing,setRefreshing]=useState(false);
  const request=useRef(0);
  function refresh(manual = false) {
    const id=++request.current;
    setRefreshing(true);
    invoke<Disk[]>("disks")
      .then((d) => {
        if(id!==request.current)return;
        setDisks(d);
        if (manual) setRefreshed((n) => n + 1);
        setPath((p) => p || d[0]?.path || "");
      })
      .catch((e) => id===request.current && onError(String(e)))
      .finally(() => {if(id===request.current)setRefreshing(false)});
  }
  useEffect(() => {
    refresh();

    return ()=>{request.current++};
  },[]);
  return {disks,path,setPath,refresh,refreshing,refreshed};
}

export function useScan() {
  const [busy,setBusy]=useState(false);
  const [waiting,setWaiting]=useState(false);
  const [stats,setStats]=useState<Stats>();
  const [reportId,setReportId]=useState(0);
  const active=useRef(false), job=useRef(0), settled=useRef(0);
  const lost=useRef(0);
  useEffect(()=>{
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

  function disconnect(report:number){
    if(!report || report!==reportId)return false;
    lost.current=report;
    setReportId(0);
    if(!active.current)setStats(undefined);
    return true;
  }
  async function cancel(){
    if(waiting)return;
    const token=job.current;
    setWaiting(true);
    try{await invoke("cancel",{job:token})}
    catch(e){if(job.current===token && active.current){setWaiting(false);throw e}}
  }
  async function scan(path:string,bulk:boolean){
    const token=++job.current;
    active.current=true;
    setBusy(true);
    setStats(undefined);
    try{
      const result=await invoke<{reportId:number;stats:Stats}>("start",{path,bulk,job:token});
      setReportId(result.reportId);
      setStats(result.stats);
    }catch(error){
      setStats(lost.current===reportId ? undefined : stats);
      throw error;
    }finally{
      settled.current=token;
      active.current=false;
      setBusy(false);
      setWaiting(false);
    }
  }
  return {busy,waiting,stats,reportId,active,disconnect,scan,cancel,lost};
}

type Query={reportId:number;id:number;offset:number;filter:string;kind:number;sort:string;asc:boolean};
export function useDirectoryPage(
  {reportId,id,offset,filter,kind,sort,asc}:Query,
  onPage:(page:Page)=>void, onError:(message:string)=>void
){
  const [loading,setLoading]=useState(false);
  const lastFilter=useRef("");
  const sequence=useRef(0);
  const handlers=useRef({onPage,onError});
  useLayoutEffect(()=>{handlers.current={onPage,onError}});
  useLayoutEffect(()=>{
    const queryId=++sequence.current;
    if(!reportId){setLoading(false);return}
    setLoading(true);
    const delay=filter && filter!==lastFilter.current ? 140 : 0;
    lastFilter.current=filter;
    const timer=setTimeout(async()=>{
      try {
        const page=await invoke<Page>("page",{
          reportId,queryId,id,offset,filter,kind:["all","folder","file","issue"][kind],sort,asc
        });
        if(queryId!==sequence.current)return;
        if(page.reportId!==reportId || page.queryId!==queryId || page.here.id!==id)
          throw new Error("目录查询已失效");
        handlers.current.onPage(page);
      }catch(error){
        if(queryId===sequence.current)handlers.current.onError(String(error));
      }finally{
        if(queryId===sequence.current)setLoading(false);
      }
    },delay);
    return ()=>{sequence.current++;clearTimeout(timer)};
  },[reportId,id,offset,filter,kind,sort,asc]);
  return loading;
}
