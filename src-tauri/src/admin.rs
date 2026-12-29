use std::{io, mem::size_of, os::windows::ffi::OsStrExt, ptr::null_mut};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{CloseHandle, ERROR_CANCELLED},
        Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY},
        System::Threading::{GetCurrentProcess, OpenProcessToken},
        UI::Shell::{ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW},
    },
};

#[tauri::command]
pub fn is_elevated() -> Result<bool, String> {
    let mut token = null_mut();
    let mut elevation = TOKEN_ELEVATION::default();
    let mut len = 0;
    // Query the current process token, including when UAC gives an admin a filtered token.
    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(io::Error::last_os_error().to_string());
        }
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            (&mut elevation as *mut TOKEN_ELEVATION).cast(),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut len,
        );
        let error = (ok == 0).then(io::Error::last_os_error);
        CloseHandle(token);
        if let Some(err) = error {
            return Err(err.to_string());
        }
    }
    Ok(elevation.TokenIsElevated != 0)
}

use crate::worker::{serve, Worker};
use std::{
    fs::{File, OpenOptions},
    os::windows::{
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{ERROR_PIPE_CONNECTED, ERROR_PIPE_LISTENING, INVALID_HANDLE_VALUE},
    Storage::FileSystem::{
        FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX, SECURITY_ANONYMOUS,
        SECURITY_SQOS_PRESENT,
    },
    System::{
        Pipes::*,
        Threading::{
            GetProcessId, OpenProcess, QueryFullProcessImageNameW, WaitForSingleObject,
            PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
    UI::Shell::SEE_MASK_NOCLOSEPROCESS,
};

fn endpoint(id: u32) -> String {
    format!(r"\\.\pipe\OrbitSpace.Scan.{}", id)
}

fn listen(id: u32) -> io::Result<File> {
    let name: Vec<_> = endpoint(id).encode_utf16().chain([0]).collect();
    let pipe = unsafe {
        CreateNamedPipeW(
            name.as_ptr(),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            65536,
            65536,
            0,
            std::ptr::null(),
        )
    };
    if pipe == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { File::from_raw_handle(pipe) })
}

fn accept(mut pipe: File, process: &impl AsRawHandle) -> io::Result<Worker> {
    let raw = pipe.as_raw_handle();
    let deadline = Instant::now() + Duration::from_secs(10);
    while unsafe { ConnectNamedPipe(raw, null_mut()) } == 0 {
        let error = io::Error::last_os_error();
        match error.raw_os_error().map(|e| e as u32) {
            Some(ERROR_PIPE_CONNECTED) => break,
            Some(ERROR_PIPE_LISTENING)
                if Instant::now() < deadline
                    && unsafe { WaitForSingleObject(process.as_raw_handle(), 15) } == 258 =>
            {
                continue
            }
            _ => return Err(error),
        }
    }
    let mut peer = 0;
    if unsafe { GetNamedPipeClientProcessId(raw, &mut peer) } == 0
        || peer == 0
        || peer != unsafe { GetProcessId(process.as_raw_handle()) }
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    if unsafe { SetNamedPipeHandleState(raw, &PIPE_WAIT, std::ptr::null(), std::ptr::null()) } == 0
    {
        return Err(io::Error::last_os_error());
    }
    // Wait for the worker to verify its peer before enabling privileged scans.
    while !crate::worker::available(&pipe)? {
        if Instant::now() >= deadline {
            return Err(io::ErrorKind::TimedOut.into());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let mut ready = [0];
    std::io::Read::read_exact(&mut pipe, &mut ready)?;
    if ready != [1] {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(Worker(Mutex::new(pipe)))
}

fn connect(id: u32) -> io::Result<File> {
    // Never allow the lower-privilege pipe server to impersonate the helper.
    let pipe = OpenOptions::new()
        .read(true)
        .write(true)
        .security_qos_flags(SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS)
        .open(endpoint(id))?;
    let mut peer = 0;
    if unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut peer) } == 0 || peer != id {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let raw = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, peer) };
    if raw.is_null() {
        return Err(io::Error::last_os_error());
    }
    let parent = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut name = vec![0u16; 32768];
    let mut len = name.len() as u32;
    if unsafe { QueryFullProcessImageNameW(parent.as_raw_handle(), 0, name.as_mut_ptr(), &mut len) }
        == 0
        || !std::env::current_exe()?
            .as_os_str()
            .encode_wide()
            .eq(name[..len as usize].iter().copied())
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    std::io::Write::write_all(&mut &pipe, &[1])?;
    Ok(pipe)
}

pub fn worker_mode() -> bool {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--scan-worker")) {
        return false;
    }
    if let Some(id) = args.next().and_then(|a| a.to_str()?.parse::<u32>().ok()) {
        if is_elevated() == Ok(true) {
            let _ = connect(id).and_then(serve);
        }
    }
    true
}

#[tauri::command]
pub fn enable_admin(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::Session>,
) -> Result<bool, String> {
    if cfg!(debug_assertions) || !cfg!(feature = "custom-protocol") {
        return Err("release_only".into());
    }
    let busy = state.busy.lock().unwrap();
    if busy.is_some() {
        return Err("busy".into());
    }
    let mut worker = state.worker.lock().unwrap();
    if is_elevated()? || worker.is_some() {
        return Ok(true);
    }
    let id = std::process::id();
    let pipe = listen(id).map_err(|e| e.to_string())?;
    let args: Vec<_> = format!("--scan-worker {id}")
        .encode_utf16()
        .chain([0])
        .collect();
    let file: Vec<u16> = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect();
    let mut request = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        hwnd: window.hwnd().map_err(|e| e.to_string())?.0,
        fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI | SEE_MASK_NOCLOSEPROCESS,
        lpVerb: w!("runas"),
        lpFile: file.as_ptr(),
        lpParameters: args.as_ptr(),
        nShow: 1,
        ..Default::default()
    };
    if unsafe { ShellExecuteExW(&mut request) } == 0 {
        return launch_failure(io::Error::last_os_error());
    }
    if request.hProcess.is_null() {
        return Err("missing worker".into());
    }
    let proc = unsafe { OwnedHandle::from_raw_handle(request.hProcess) };
    *worker = Some(Arc::new(accept(pipe, &proc).map_err(|e| e.to_string())?));
    Ok(true)
}

fn launch_failure(error: io::Error) -> Result<bool, String> {
    if error.raw_os_error() == Some(ERROR_CANCELLED as i32) {
        Ok(false)
    } else {
        Err(error.to_string())
    }
}

#[cfg(test)]
pub(crate) fn test_page(dir: &std::path::Path) -> orbit_engine::Page {
    let id = std::process::id();
    let pipe = listen(id).unwrap();
    let mut child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "admin::tests::same_binary_pipe_scan_page_and_disconnect",
        ])
        .env("ORBITSPACE_PIPE_TEST_PID", id.to_string())
        .spawn()
        .unwrap();
    let worker = accept(pipe, &child).unwrap();
    worker
        .scan(
            dir.display().to_string(),
            false,
            1,
            &std::sync::atomic::AtomicBool::new(false),
            |_| {},
        )
        .unwrap()
        .unwrap();
    let page = worker
        .page(0, 0, String::new(), "all".into(), "allocated".into(), false)
        .unwrap()
        .unwrap();
    drop(worker);
    assert!(child.wait().unwrap().success());
    page
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_current_token_without_requesting_elevation() {
        is_elevated().unwrap();
    }

    #[test]
    fn cancelled_consent_is_distinct_from_failure() {
        assert_eq!(
            launch_failure(io::Error::from_raw_os_error(1223)),
            Ok(false)
        );
        assert!(launch_failure(io::Error::from_raw_os_error(5)).is_err());
    }

    #[test]
    fn same_binary_pipe_scan_page_and_disconnect() {
        use std::sync::atomic::AtomicBool;
        if let Ok(pid) = std::env::var("ORBITSPACE_PIPE_TEST_PID") {
            assert!(serve(connect(pid.parse().unwrap()).unwrap()).is_err());
            return;
        }
        let id = std::process::id();
        let pipe = listen(id).unwrap();
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "admin::tests::same_binary_pipe_scan_page_and_disconnect",
            ])
            .env("ORBITSPACE_PIPE_TEST_PID", id.to_string())
            .spawn()
            .unwrap();
        let worker = accept(pipe, &child).unwrap();
        let dir = std::env::current_dir()
            .unwrap()
            .join("src")
            .display()
            .to_string();
        let mut progress = 0;
        let stats = worker
            .scan(dir, false, 7, &AtomicBool::new(false), |_| progress += 1)
            .unwrap()
            .unwrap();
        assert!(stats.files > 0 && progress > 0);
        assert!(worker
            .scan(
                r"\\server\share".into(),
                false,
                8,
                &AtomicBool::new(false),
                |_| {}
            )
            .unwrap()
            .is_err());
        let page = worker
            .page(0, 0, "main.rs".into(), "file".into(), "name".into(), true)
            .unwrap()
            .unwrap();
        assert_eq!(page.items[0].name, "main.rs");
        let hits = worker
            .search(
                orbit_engine::Search {
                    direct: true,
                    pattern: "mai?.rs".into(),
                    ..Default::default()
                },
                0,
            )
            .unwrap()
            .unwrap();
        assert!(hits.done);
        assert_eq!(hits.total, 1);
        assert_eq!(hits.items[0].0.id, page.items[0].id);
        assert!(hits.items[0].1.ends_with(r"\main.rs"));
        let result = worker
            .analyze(0, &crate::analysis::Roots::current())
            .unwrap()
            .unwrap();
        assert_eq!(
            result.groups.iter().map(|g| g.count).sum::<u64>(),
            stats.files
        );
        drop(worker);
        assert!(child.wait().unwrap().success());
    }
}
