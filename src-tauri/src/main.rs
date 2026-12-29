#![cfg_attr(not(test), windows_subsystem = "windows")]
mod analysis;
mod cloud;
mod reports;
mod target;
use reports::Reports;
#[cfg(windows)]
mod admin;
#[cfg(windows)]
mod worker;
#[cfg(not(windows))]
mod admin {
    #[tauri::command]
    pub fn is_elevated() -> Result<bool, String> {
        Err("unsupported".into())
    }
    #[tauri::command]
    pub fn enable_admin() -> Result<bool, String> {
        Err("unsupported".into())
    }
}

use orbit_engine::{scan, Disk, Page, Report, Stats};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{Emitter, Manager, State};
#[derive(Default)]
struct Session {
    reports: Mutex<Reports>,
    busy: Mutex<Option<u32>>,
    stop: AtomicBool,
    result: Mutex<Option<Report>>,
    #[cfg(windows)]
    worker: Mutex<Option<std::sync::Arc<worker::Worker>>>,
    #[cfg(windows)]
    remote: AtomicBool,
}
#[cfg(windows)]
impl Session {
    fn worker(&self) -> Option<std::sync::Arc<worker::Worker>> {
        self.worker.lock().unwrap().clone()
    }
    fn disconnected(
        &self,
        app: &tauri::AppHandle,
        worker: &std::sync::Arc<worker::Worker>,
    ) -> String {
        let mut slot = self.worker.lock().unwrap();
        if slot
            .as_ref()
            .is_some_and(|current| std::sync::Arc::ptr_eq(current, worker))
        {
            *slot = None;
            let lost = if self.remote.swap(false, Ordering::AcqRel) {
                self.reports.lock().unwrap().disconnect()
            } else {
                0
            };
            app.state::<cloud::Cloud>().invalidate();
            let _ = app.emit("admin-disconnected", lost);
        }
        "管理员扫描进程已断开，请重新授权并扫描".into()
    }
}
#[tauri::command]
async fn disks() -> Result<Vec<Disk>, String> {
    // Querying a slow or removable volume must not stall the UI thread.
    tauri::async_runtime::spawn_blocking(orbit_engine::disks)
        .await
        .map_err(|e| e.to_string())
}
#[tauri::command]
fn cancel(state: State<'_, Session>, job: u32) {
    let busy = state.busy.lock().unwrap();
    if *busy != Some(job) {
        return;
    }
    state.stop.store(true, Ordering::Relaxed)
}
#[derive(serde::Serialize)]
struct DesktopPage {
    #[serde(flatten)]
    page: Page,
    token: u64,
    #[serde(rename = "reportId")]
    report_id: u64,
    #[serde(rename = "queryId")]
    query_id: u64,
}
#[tauri::command]
async fn page(
    app: tauri::AppHandle,
    state: State<'_, Session>,
    cloud: State<'_, cloud::Cloud>,
    report_id: u64,
    query_id: u64,
    id: usize,
    offset: usize,
    filter: String,
    kind: String,
    sort: String,
    asc: bool,
) -> Result<DesktopPage, String> {
    let token = {
        let busy = state.busy.lock().unwrap();
        if busy.is_some() {
            return Err("扫描中".into());
        }
        let mut reports = state.reports.lock().unwrap();
        reports.begin(report_id, query_id)?;
        cloud.invalidate()
    };
    let page = read_page(app, &state, id, offset, filter, kind, sort, asc).await?;
    let reports = state.reports.lock().unwrap();
    if !reports.current(report_id, query_id) {
        return Err("报告已更新".into());
    }
    cloud.remember(token, &page);
    Ok(DesktopPage {
        page,
        token,
        report_id,
        query_id,
    })
}

#[tauri::command]
async fn search(
    app: tauri::AppHandle,
    report_id: u64,
    query_id: u64,
    q: orbit_engine::Search,
    offset: usize,
) -> Result<orbit_engine::Hits, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = app.state::<Session>();
        let valid = || {
            session.busy.lock().unwrap().is_none()
                && session.reports.lock().unwrap().current(report_id, query_id)
        };
        if !valid() {
            return Err("报告已更新".to_string());
        }
        let local = || {
            session
                .result
                .lock()
                .unwrap()
                .as_ref()
                .and_then(|r| r.search(q.clone(), offset))
        };
        #[cfg(windows)]
        let h = if session.remote.load(Ordering::Acquire) {
            let w = session.worker().ok_or("扫描进程已退出")?;
            w.search(q.clone(), offset)
                .map_err(|_| session.disconnected(&app, &w))?
        } else {
            local()
        };
        #[cfg(not(windows))]
        let h = local();
        if !valid() {
            return Err("报告已更新".to_string());
        }
        h.ok_or("搜索条件无效".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn analyze(
    app: tauri::AppHandle,
    report_id: u64,
    query_id: u64,
    id: usize,
) -> Result<analysis::Summary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = app.state::<Session>();
        let valid = || {
            session.busy.lock().unwrap().is_none()
                && session.reports.lock().unwrap().current(report_id, query_id)
        };
        if !valid() {
            return Err("报告已更新".to_string());
        }
        let roots = analysis::Roots::current();
        let local = || {
            session
                .result
                .lock()
                .unwrap()
                .as_ref()
                .and_then(|r| analysis::summarize(r, id, &roots))
        };
        #[cfg(windows)]
        let h = if session.remote.load(Ordering::Acquire) {
            let w = session.worker().ok_or("扫描进程已退出")?;
            w.analyze(id, &roots)
                .map_err(|_| session.disconnected(&app, &w))?
        } else {
            local()
        };
        #[cfg(not(windows))]
        let h = local();
        if !valid() {
            return Err("报告已更新".to_string());
        }
        h.ok_or("目录已失效".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn reveal(path: String, select: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        let p = std::path::Path::new(&path);
        let parent = p.parent().and_then(|p| p.to_str()).ok_or("无效目录")?;
        target::check(parent)?;
        if path.contains(['"', '\0', '/'])
            || path[3..].contains(':')
            || path.ends_with(['.', ' '])
            || p.symlink_metadata()
                .map_err(|e| e.to_string())?
                .file_attributes()
                & 0x400
                != 0
        {
            return Err("无效路径".into());
        }
        let mut cmd = std::process::Command::new(
            std::path::PathBuf::from(std::env::var_os("SystemRoot").ok_or("Windows")?)
                .join("explorer.exe"),
        );
        if select {
            cmd.arg("/select,").arg(p);
        } else {
            cmd.arg(parent);
        }
        cmd.spawn().map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    Err("Windows only".into())
}
async fn read_page(
    app: tauri::AppHandle,
    state: &Session,
    id: usize,
    offset: usize,
    filter: String,
    kind: String,
    sort: String,
    asc: bool,
) -> Result<Page, String> {
    #[cfg(windows)]
    if state.remote.load(Ordering::Acquire) {
        let worker = state.worker().ok_or("扫描进程已退出")?;
        return tauri::async_runtime::spawn_blocking(move || {
            worker
                .page(id, offset, filter, kind, sort, asc)
                .map_err(|_| app.state::<Session>().disconnected(&app, &worker))?
                .ok_or("目录已失效".into())
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Session>()
            .result
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|r| r.query(id, offset, &filter, &kind, &sort, asc))
            .ok_or("目录已失效".into())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Completed {
    report_id: u64,
    stats: Stats,
}
#[tauri::command]
async fn start(
    app: tauri::AppHandle,
    path: String,
    bulk: bool,
    job: u32,
) -> Result<Completed, String> {
    let state = app.state::<Session>();
    {
        let mut busy = state.busy.lock().unwrap();
        if busy.is_some() {
            return Err("已有扫描任务".into());
        }
        state.stop.store(false, Ordering::Relaxed);
        *busy = Some(job);
        state.reports.lock().unwrap().cancel_queries();
        app.state::<cloud::Cloud>().invalidate();
    }
    let handle = app.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let session = handle.state::<Session>();
        #[cfg(windows)]
        if let Some(worker) = session.worker() {
            let stats = worker
                .scan(path, bulk, job, &session.stop, |stats| {
                    let _ = handle.emit("progress", (job, stats));
                })
                .map_err(|_| session.disconnected(&handle, &worker))??;
            session.remote.store(true, Ordering::Release);
            session.result.lock().unwrap().take();
            return Ok(stats);
        }
        target::check(&path)?;
        // Keep the last successful report available until replacement succeeds.
        let report = scan(path.into(), bulk, &session.stop, |s| {
            let _ = handle.emit("progress", (job, s.clone()));
        })?;
        let stats = report.stats.clone();
        if session.stop.load(Ordering::Relaxed) {
            return Err("扫描已取消".into());
        }
        let previous = session.result.lock().unwrap().replace(report);
        drop(previous);
        Ok::<Stats, String>(stats)
    })
    .await;
    let mut busy = state.busy.lock().unwrap();
    *busy = None;
    let stats = outcome.map_err(|e| e.to_string())??;
    let report_id = state.reports.lock().unwrap().replace();
    Ok(Completed { report_id, stats })
}
#[tauri::command]
async fn shortcuts(app: tauri::AppHandle) -> Vec<String> {
    let paths = app.path();
    [
        paths.download_dir(),
        paths.desktop_dir(),
        paths.document_dir(),
        paths.picture_dir(),
    ]
    .into_iter()
    .map(|dir| {
        dir.ok()
            .and_then(|p| p.into_os_string().into_string().ok())
            .unwrap_or_default()
    })
    .collect()
}

fn main() {
    #[cfg(windows)]
    if admin::worker_mode() {
        return;
    }
    let mut context = tauri::generate_context!();
    // Don't share an active WebView2 profile across Windows integrity levels.
    if admin::is_elevated() == Ok(true) {
        for window in &mut context.config_mut().app.windows {
            window.data_directory = Some("AdminWebView".into());
            window.title = "OrbitSpace · Administrator".into();
        }
    }
    tauri::Builder::default()
        // Show the local UI as soon as WebView2 loads it, independently of disk I/O.
        .on_page_load(|view, page| {
            if matches!(page.event(), tauri::webview::PageLoadEvent::Finished) {
                let _ = view.window().show();
            }
        })
        .manage(Session::default())
        .manage(cloud::Cloud::default())
        .invoke_handler(tauri::generate_handler![
            cloud::cloud_preview,
            cloud::cloud_login,
            cloud::transfer::cloud_stage,
            cloud::transfer::cloud_check,
            cloud::transfer::cloud_cancel,
            cloud::transfer::cloud_send,
            cloud::cloud_logout,
            disks,
            shortcuts,
            start,
            cancel,
            analyze,
            search,
            reveal,
            page,
            admin::is_elevated,
            admin::enable_admin
        ])
        .run(context)
        .expect("OrbitSpace startup failed")
}
