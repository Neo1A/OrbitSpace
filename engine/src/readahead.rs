//! Bounded read-ahead for Windows directory metadata. Only the coordinator
//! assigns node IDs, accumulates sizes, and decides which hard link owns bytes.
use super::{usn::Journal, windows, Entry};
use std::{
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{channel, Receiver, Sender},
        Arc, Mutex,
    },
    thread::Scope,
};

// Cap speculative directory data independently of the foreground traversal.
// If a wide listing exceeds the budget the coordinator reads it normally.
const MAX_PENDING: usize = 96;
const BATCH_ENTRIES: usize = 1024;
const BATCH_DIRS: usize = 8;
const PAGE_WORDS: usize = 65536 / std::mem::size_of::<u64>();

type Listing = Vec<Entry>;
fn read(
    journal: Option<&Journal>,
    dir: &Path,
    stop: &AtomicBool,
    page: &mut [u64],
    limit: usize,
) -> Option<Listing> {
    if stop.load(Ordering::Relaxed) {
        return None;
    }
    let mut entries = windows::listing(journal, dir, stop, page, limit)?;
    entries.sort_unstable_by(|a, b| a.name.cmp(&b.name));
    Some(entries)
}

// Small subtrees are extremely common (e.g. package or build directories).
// Read a short prefix in the same sorted, last-child-first order as scan_inner.
// Stop before a fallback: only the coordinator knows what read_dir will return.
type Batch = VecDeque<Listing>;
type Job = (PathBuf, Sender<Batch>);
fn prefetch(
    journal: Option<&Journal>,
    root: PathBuf,
    stop: &AtomicBool,
    page: &mut [u64],
) -> Batch {
    let mut dirs = vec![root];
    let mut batch = Batch::new();
    let mut count = 0;
    while let Some(dir) = dirs.pop() {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let Some(list) = read(journal, &dir, stop, page, BATCH_ENTRIES - count) else {
            break;
        };
        count += list.len();
        let more = batch.len() + 1 < BATCH_DIRS && count < BATCH_ENTRIES;
        if more {
            // Only this many paths can still be consumed by this job. Keep
            // the tail of each sibling list, in coordinator stack order.
            let from = dirs.len();
            let budget = BATCH_DIRS - batch.len() - 1;
            dirs.extend(
                list.iter()
                    .rev()
                    .filter(|e| e.is_dir())
                    .take(budget)
                    .map(|e| dir.join(&e.name)),
            );
            dirs[from..].reverse();
        }
        batch.push_back(list);
        if !more {
            break;
        }
    }
    batch
}

pub struct Reader<'a, 'env: 'a> {
    journal: Option<&'env Journal>,
    scope: &'a Scope<'a, 'env>,
    stop: &'env AtomicBool,
    threads: usize,
    sender: Option<Sender<Job>>,
    pending: HashMap<usize, Receiver<Batch>>,
    current: Batch,
    page: Vec<u64>,
}

impl<'a, 'env: 'a> Reader<'a, 'env> {
    pub fn new(
        journal: Option<&'env Journal>,
        scope: &'a Scope<'a, 'env>,
        stop: &'env AtomicBool,
        threads: usize,
    ) -> Self {
        Self {
            journal,
            scope,
            stop,
            threads,
            sender: None,
            pending: HashMap::new(),
            current: Batch::new(),
            page: vec![0; PAGE_WORDS],
        }
    }
    fn start(&mut self) {
        let (tx, rx) = channel::<Job>();
        let queue = Arc::new(Mutex::new(rx));
        for _ in 0..self.threads {
            let rx = queue.clone();
            let stop = self.stop;
            let journal = self.journal;
            self.scope.spawn(move || {
                let mut page = vec![0; PAGE_WORDS];
                while !stop.load(Ordering::Relaxed) {
                    let task = rx.lock().unwrap().recv();
                    let Ok((path, reply)) = task else { break };
                    let _ = reply.send(prefetch(journal, path, stop, &mut page));
                }
            });
        }
        self.sender = Some(tx);
    }

    pub fn next(
        &mut self,
        path: &Path,
        id: usize,
        siblings: &[(PathBuf, usize)],
    ) -> Option<Listing> {
        if self.stop.load(Ordering::Relaxed) {
            return None;
        }
        if self.current.is_empty() {
            // Start lazily: a single path or a small folder needs no worker pool.
            if self.sender.is_none() && self.threads > 1 && siblings.len() >= 6 {
                self.start();
            }
            if let Some(sender) = &self.sender {
                // Leave room for nested branches while wide ancestors have jobs in flight.
                let width = (MAX_PENDING - self.pending.len())
                    .div_ceil(4)
                    .min(self.threads * 2);
                for (dir, key) in siblings.iter().rev().take(width) {
                    if self.pending.len() >= MAX_PENDING || self.stop.load(Ordering::Relaxed) {
                        break;
                    }
                    self.pending.entry(*key).or_insert_with(|| {
                        let (tx, rx) = channel();
                        let _ = sender.send((dir.clone(), tx));
                        rx
                    });
                }
            }
            if let Some(reply) = self.pending.remove(&id) {
                self.current = reply.recv().ok()?;
            }
        }
        // A nested branch can always make progress when all slots are occupied.
        self.current
            .pop_front()
            .or_else(|| read(self.journal, path, self.stop, &mut self.page, usize::MAX))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_releases_pending_work_and_stops_prefetch() {
        let dir = std::env::current_dir().unwrap().join("src");
        let stop = AtomicBool::new(false);
        let siblings: Vec<_> = (1..24).map(|id| (dir.clone(), id)).collect();
        std::thread::scope(|scope| {
            let mut reader = Reader::new(None, scope, &stop, 3);
            let rows = reader.next(&dir, 0, &siblings).unwrap();
            assert!(!rows.is_empty());
            assert!(!reader.pending.is_empty());
            stop.store(true, Ordering::Relaxed);
            assert!(reader.next(&dir, 23, &siblings[..22]).is_none());
        });
    }
}
