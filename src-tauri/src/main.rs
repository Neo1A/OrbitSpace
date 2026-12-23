#![windows_subsystem = "windows"]
use orbit_engine::{scan, Disk, Page, Report, Stats};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{Emitter, Manager, State};
#[derive(Default)]
struct Session {
    busy: Mutex<bool>,
    stop: AtomicBool,
    result: Mutex<Option<Report>>,
}
#[tauri::command]
fn disks() -> Vec<Disk> {
    orbit_engine::disks()
}
#[tauri::command]
fn cancel(state: State<Session>) {
    state.stop.store(true, Ordering::Relaxed)
}
#[tauri::command]
fn page(state: State<Session>, id: usize, offset: usize, filter: String) -> Result<Page, String> {
    state
        .result
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|r| r.page(id, offset, &filter))
        .ok_or("目录已失效".into())
}
#[tauri::command]
async fn start(app: tauri::AppHandle, path: String, bulk: bool) -> Result<Stats, String> {
    let state = app.state::<Session>();
    {
        let mut busy = state.busy.lock().unwrap();
        if *busy {
            return Err("已有扫描任务".into());
        }
        state.stop.store(false, Ordering::Relaxed);
        *busy = true;
    }
    let handle = app.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let session = handle.state::<Session>();
        drop(session.result.lock().unwrap().take());
        let report = scan(path.into(), bulk, &session.stop, |s| {
            let _ = handle.emit("progress", s.clone());
        })?;
        let stats = report.stats.clone();
        *session.result.lock().unwrap() = Some(report);
        Ok::<Stats, String>(stats)
    })
    .await;
    *state.busy.lock().unwrap() = false;
    outcome.map_err(|e| e.to_string())?
}
fn main() {
    tauri::Builder::default()
        .manage(Session::default())
        .invoke_handler(tauri::generate_handler![disks, start, cancel, page])
        .run(tauri::generate_context!())
        .expect("OrbitSpace startup failed")
}
