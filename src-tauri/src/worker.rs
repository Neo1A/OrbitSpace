use crate::analysis::{summarize, Roots, Summary};
use orbit_engine::{Hits, Search};
use orbit_engine::{Page, ScanSession, Stats};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::{self, Read, Write},
    os::windows::io::AsRawHandle,
    ptr::null_mut,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use windows_sys::Win32::System::Pipes::PeekNamedPipe;

#[derive(Serialize, Deserialize)]
enum Request {
    Scan {
        path: String,
        bulk: bool,
        job: u32,
    },
    Cancel(u32),
    Search(Search, usize),
    Analyze(usize, Roots),
    Page {
        id: usize,
        offset: usize,
        filter: String,
        kind: String,
        sort: String,
        asc: bool,
    },
}

#[derive(Serialize, Deserialize)]
enum Reply {
    Checkpoint(usize),
    Progress(Stats),
    Done(Result<Stats, String>),
    Page(Option<Page>),
    Hits(Option<Hits>),
    Analysis(Option<Summary>),
}

fn send(file: &File, value: &impl Serialize) -> io::Result<()> {
    let bytes = serde_json::to_vec(value)?;
    let mut dest = file;
    dest.write_all(&(bytes.len() as u32).to_le_bytes())?;
    dest.write_all(&bytes)
}

fn receive<T: serde::de::DeserializeOwned>(mut file: &File, limit: usize) -> io::Result<T> {
    let mut size = [0; 4];
    file.read_exact(&mut size)?;
    let len = u32::from_le_bytes(size) as usize;
    if len > limit {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut bytes = vec![0; len];
    file.read_exact(&mut bytes)?;
    Ok(serde_json::from_slice(&bytes)?)
}

pub(crate) fn available(file: &File) -> io::Result<bool> {
    let mut count = 0;
    if unsafe {
        PeekNamedPipe(
            file.as_raw_handle(),
            null_mut(),
            0,
            null_mut(),
            &mut count,
            null_mut(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(count > 0)
}

// Only the unelevated desktop process writes the encrypted checkpoint.
fn persist(bytes: &[u8]) -> io::Result<()> {
    let dest = orbit_engine::usn::path().ok_or(io::ErrorKind::NotFound)?;
    std::fs::create_dir_all(dest.parent().unwrap())?;
    let temp = dest.with_extension(format!("{}.tmp", std::process::id()));
    let mut f = File::create_new(&temp)?;
    let result = (|| {
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&temp, &dest)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

pub struct Worker(pub Mutex<File>);
impl Worker {
    pub fn scan(
        &self,
        path: String,
        bulk: bool,
        job: u32,
        stop: &AtomicBool,
        mut notify: impl FnMut(Stats),
    ) -> io::Result<Result<Stats, String>> {
        let pipe = self.0.lock().unwrap();
        send(&pipe, &Request::Scan { path, bulk, job })?;
        let mut save_failed = false;
        let mut cancelled = false;
        loop {
            if stop.load(Ordering::Relaxed) && !cancelled {
                send(&pipe, &Request::Cancel(job))?;
                cancelled = true;
            }
            if !available(&pipe)? {
                std::thread::sleep(Duration::from_millis(20));
                continue;
            }
            match receive(&pipe, 16 << 20)? {
                Reply::Progress(stats) => notify(stats),
                Reply::Checkpoint(n) if n > 0 && n <= orbit_engine::usn::LIMIT => {
                    let mut bytes = vec![0; n];
                    (&*pipe).read_exact(&mut bytes)?;
                    save_failed = persist(&bytes).is_err();
                }
                Reply::Done(mut outcome) => {
                    if save_failed {
                        if let Ok(stats) = &mut outcome {
                            stats.mode.push_str(" · 未持久化");
                        }
                    }
                    return Ok(outcome);
                }
                _ => return Err(io::ErrorKind::InvalidData.into()),
            }
        }
    }

    pub fn analyze(&self, id: usize, roots: &Roots) -> io::Result<Option<Summary>> {
        let pipe = self.0.lock().unwrap();
        send(&pipe, &Request::Analyze(id, roots.clone()))?;
        match receive(&pipe, 32 << 20)? {
            Reply::Analysis(h) => Ok(h),
            _ => Err(io::ErrorKind::InvalidData.into()),
        }
    }
    pub fn search(&self, q: Search, offset: usize) -> io::Result<Option<Hits>> {
        let pipe = self.0.lock().unwrap();
        send(&pipe, &Request::Search(q, offset))?;
        match receive(&pipe, 32 << 20)? {
            Reply::Hits(h) => Ok(h),
            _ => Err(io::ErrorKind::InvalidData.into()),
        }
    }
    pub fn page(
        &self,
        id: usize,
        offset: usize,
        filter: String,
        kind: String,
        sort: String,
        asc: bool,
    ) -> io::Result<Option<Page>> {
        let pipe = self.0.lock().unwrap();
        send(
            &pipe,
            &Request::Page {
                id,
                offset,
                filter,
                kind,
                sort,
                asc,
            },
        )?;
        match receive(&pipe, 32 << 20)? {
            Reply::Page(page) => Ok(page),
            _ => Err(io::ErrorKind::InvalidData.into()),
        }
    }
}

// One serial reader; only the scan thread writes while a job is running.
// Keep the full tree here so large volumes need no bulk IPC or temporary files.
pub fn serve(reader: File) -> io::Result<()> {
    let writer = Arc::new(reader.try_clone()?);
    let session = Arc::new(Mutex::new(ScanSession::incremental()));
    let report = Arc::new(Mutex::new(None::<orbit_engine::Report>));
    let mut running: Option<(
        u32,
        Arc<AtomicBool>,
        std::thread::JoinHandle<io::Result<()>>,
    )> = None;
    loop {
        // Synchronous Windows handles serialize I/O. Avoid a blocking read
        // while the scanner may be writing progress through the same pipe.
        if running.as_ref().is_some_and(|(_, _, t)| !t.is_finished()) && !available(&reader)? {
            std::thread::sleep(Duration::from_millis(20));
            continue;
        }
        let cmd: Request = receive(&reader, 512 << 10)?;
        if let Request::Cancel(job) = cmd {
            if let Some((id, stop, _)) = &running {
                if job == *id {
                    stop.store(true, Ordering::Relaxed);
                }
            }
            continue;
        }
        if let Some((_, _, thread)) = running.take() {
            thread
                .join()
                .map_err(|_| io::Error::other("scanner stopped"))??;
        }
        match cmd {
            Request::Scan { path, bulk, job } => {
                let stop = Arc::new(AtomicBool::new(false));
                let flag = stop.clone();
                let output = writer.clone();
                let saved = report.clone();
                let scanner = session.clone();
                let thread = std::thread::spawn(move || {
                    let outcome = crate::target::check(&path)
                        .and_then(|()| {
                            scanner
                                .lock()
                                .unwrap()
                                .scan(path.into(), bulk, &flag, |stats| {
                                    if send(&output, &Reply::Progress(stats.clone())).is_err() {
                                        flag.store(true, Ordering::Relaxed);
                                    }
                                })
                        })
                        .and_then(|tree| {
                            if flag.load(Ordering::Relaxed) {
                                return Err("扫描已取消".into());
                            }
                            let stats = tree.stats.clone();
                            *saved.lock().unwrap() = Some(tree);
                            Ok(stats)
                        });
                    if outcome.is_ok() {
                        if let Some(b) = scanner.lock().unwrap().take_checkpoint() {
                            send(&output, &Reply::Checkpoint(b.len()))?;
                            (&*output).write_all(&b)?;
                        }
                    }
                    send(&output, &Reply::Done(outcome))
                });
                running = Some((job, stop, thread));
            }
            Request::Page {
                id,
                offset,
                filter,
                kind,
                sort,
                asc,
            } => {
                let page = report
                    .lock()
                    .unwrap()
                    .as_ref()
                    .and_then(|tree| tree.query(id, offset, &filter, &kind, &sort, asc));
                send(&writer, &Reply::Page(page))?;
            }
            Request::Search(q, offset) => {
                let h = report
                    .lock()
                    .unwrap()
                    .as_ref()
                    .and_then(|r| r.search(q, offset));
                send(&writer, &Reply::Hits(h))?;
            }
            Request::Analyze(id, roots) => {
                let h = report
                    .lock()
                    .unwrap()
                    .as_ref()
                    .and_then(|r| summarize(r, id, &roots));
                send(&writer, &Reply::Analysis(h))?;
            }
            Request::Cancel(_) => unreachable!(),
        }
    }
}
