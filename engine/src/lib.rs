pub mod ntfs;
#[cfg(windows)]
mod readahead;
#[cfg(windows)]
pub mod usn;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::disks;
#[cfg(not(windows))]
pub fn disks() -> Vec<Disk> {
    vec![]
}
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::Instant,
};
#[derive(Serialize)]
pub struct Disk {
    pub path: String,
    pub total: u64,
    pub free: u64,
}
#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Stats {
    pub files: u64,
    pub folders: u64,
    pub logical: u64,
    pub allocated: u64,
    pub errors: u64,
    pub skipped: u64,
    pub aliases: u64,
    pub estimated: u64,
    pub verified: u64,
    pub batched: u64,
    /// Live directories with at least one NTFS-verified file.
    pub indexed_dirs: u64,
    pub elapsed: u64,
    pub mode: String,
    pub examples: Vec<String>,
}
#[derive(Default, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(Debug, Eq, PartialEq))]
pub struct Row {
    pub id: usize,
    pub name: String,
    pub folder: bool,
    pub logical: u64,
    pub allocated: u64,
    pub files: u64,
    pub parent: usize,
    pub modified: u64,
    /// Subtree issues: read error, estimate, skipped reparse point. Bit 3 marks a duplicate link.
    pub flags: u8,
}
#[derive(Default)]
struct Node {
    row: Row,
    kids: Vec<usize>,
}
// One immutable report owns its last non-default ordering. Never reuse node IDs across scans.
const QUERY_CACHE_BYTES: usize = 16 * 1024 * 1024;
#[derive(PartialEq)]
struct QueryKey {
    directory: usize,
    filter: String,
    kind: String,
    sort: String,
    asc: bool,
}
struct OrderingIndex {
    key: QueryKey,
    ids: Vec<usize>,
}
impl OrderingIndex {
    fn fits(&self) -> bool {
        self.ids.capacity() * std::mem::size_of::<usize>()
            + self.key.filter.capacity()
            + self.key.kind.capacity()
            + self.key.sort.capacity()
            <= QUERY_CACHE_BYTES
    }
}
mod search;
pub use search::{Hits, Search};
pub struct Report {
    search: std::sync::Mutex<search::Index>,
    index: std::sync::Mutex<Option<OrderingIndex>>,
    pub stats: Stats,
    nodes: Vec<Node>,
}
#[derive(Serialize, Deserialize)]
pub struct Page {
    pub here: Row,
    pub largest: Vec<Row>,
    pub items: Vec<Row>,
    pub total: usize,
    pub crumbs: Vec<Row>,
}
impl Report {
    /// Borrow the immutable scan snapshot without paging or re-reading the disk.
    pub fn entry(&self, id: usize) -> Option<(&Row, &[usize])> {
        self.nodes.get(id).map(|n| (&n.row, n.kids.as_slice()))
    }

    pub fn page(&self, id: usize, offset: usize, filter: &str) -> Option<Page> {
        self.query(id, offset, filter, "all", "allocated", false)
    }
    pub fn query(
        &self,
        id: usize,
        offset: usize,
        filter: &str,
        kind: &str,
        sort: &str,
        asc: bool,
    ) -> Option<Page> {
        let n = self.nodes.get(id)?;
        let mut crumbs = vec![n.row.clone()];
        while crumbs.last()?.id != 0 {
            crumbs.push(self.nodes.get(crumbs.last()?.parent)?.row.clone())
        }
        crumbs.reverse();
        let q = filter.to_lowercase();
        let slice = |ids: &[usize]| Page {
            here: n.row.clone(),
            largest: n
                .kids
                .iter()
                .take(10)
                .map(|&i| self.nodes[i].row.clone())
                .collect(),
            total: ids.len(),
            crumbs,
            items: ids
                .iter()
                .skip(offset)
                .take(100)
                .map(|&i| self.nodes[i].row.clone())
                .collect(),
        };
        if q.is_empty() && kind == "all" && sort == "allocated" && !asc {
            return Some(slice(&n.kids));
        }
        let key = QueryKey {
            directory: id,
            filter: q,
            kind: kind.into(),
            sort: sort.into(),
            asc,
        };
        let mut guard = self.index.lock().unwrap();
        if let Some(index) = guard.as_ref().filter(|index| index.key == key) {
            return Some(slice(&index.ids));
        }
        let q = &key.filter;
        let mut matches = Vec::new();
        matches.extend(n.kids.iter().copied().filter(|&i| {
            let r = &self.nodes[i].row;
            (match kind {
                "folder" => r.folder,
                "file" => !r.folder,
                "issue" => r.flags & 7 != 0,
                _ => true,
            }) && (q.is_empty() || r.name.to_lowercase().contains(q.as_str()))
        }));
        if sort != "allocated" || asc {
            matches.sort_unstable_by(|&a, &b| {
                let (x, y) = (&self.nodes[a].row, &self.nodes[b].row);
                let cmp = match sort {
                    "name" => x.name.cmp(&y.name),
                    "logical" => x.logical.cmp(&y.logical),
                    _ => x.allocated.cmp(&y.allocated),
                };
                (if asc { cmp } else { cmp.reverse() })
                    .then_with(|| x.name.cmp(&y.name))
                    .then(a.cmp(&b))
            });
        }
        let page = slice(&matches);
        let index = OrderingIndex { key, ids: matches };
        if index.fits() {
            *guard = Some(index);
        }
        Some(page)
    }
}

#[cfg(windows)]
fn link(m: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    m.file_attributes() & 1024 != 0
}
#[cfg(not(windows))]
fn link(m: &fs::Metadata) -> bool {
    m.is_symlink()
}
#[cfg(unix)]
fn measure(path: &Path, _: u64) -> Option<(u32, u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let m = fs::symlink_metadata(path).ok()?;
    Some((m.dev() as u32, m.ino(), m.blocks() * 512))
}
#[cfg(windows)]
use windows::measure;
fn issue(stats: &mut Stats, path: &Path) {
    stats.errors += 1;
    if stats.examples.len() < 8 {
        stats.examples.push(path.display().to_string())
    }
}
// A live file and an indexed file with the same identity must always use
// the same set, even when their lengths differ. A sequence mismatch (slot
// reuse), another volume or a new file uses the original full identity key.
struct FileIds<'a> {
    index: Option<&'a ntfs::Index>,
    slots: Vec<u64>,
    last_hit: Option<usize>,
    volume: Option<u32>,
    pages: Vec<Option<Box<[u16]>>>,
    other: HashSet<(u32, u64)>,
}
impl<'a> FileIds<'a> {
    fn new(index: Option<&'a ntfs::Index>) -> Self {
        Self {
            index,
            slots: vec![0; index.map_or(0, |i| i.slots().div_ceil(64))],
            other: HashSet::new(),
            last_hit: None,
            volume: None,
            pages: Vec::new(),
        }
    }

    fn insert(&mut self, volume: u32, id: u64) -> bool {
        if let Some(slot) = self.index.and_then(|i| i.matching_slot(volume, id)) {
            let word = &mut self.slots[slot / 64];
            let bit = 1u64 << (slot % 64);
            let new = *word & bit == 0;
            *word |= bit;
            new
        } else if self.index.is_none() {
            // A Windows NTFS file reference packs a sequence above a 48-bit slot.
            // Split *all* keys losslessly, including opaque IDs from other filesystems.
            // Only the first nonzero sequence per slot/volume occupies the fast path.
            let slot = id & ((1u64 << 48) - 1);
            let seq = (id >> 48) as u16;
            if seq != 0 && slot < 1 << 21 && *self.volume.get_or_insert(volume) == volume {
                const PER_PAGE: usize = 4096;
                let page = slot as usize / PER_PAGE;
                if page >= self.pages.len() {
                    self.pages.resize_with(page + 1, || None);
                }
                let entries =
                    self.pages[page].get_or_insert_with(|| vec![0; PER_PAGE].into_boxed_slice());
                let current = &mut entries[slot as usize % PER_PAGE];
                if *current == 0 {
                    *current = seq;
                    return true;
                }
                if *current == seq {
                    return false;
                }
            }
            self.other.insert((volume, id))
        } else {
            self.other.insert((volume, id))
        }
    }
}

struct Entry {
    modified: u64,
    name: std::ffi::OsString,
    attrs: u32,
    len: u64,
    cached: Option<(u32, u64, u64)>,
}
impl Entry {
    fn is_dir(&self) -> bool {
        self.attrs & 0x410 == 16
    }
}

// Most Windows batches already contain all file identities and sizes.
// Only split the exceptional files across threads if there is real I/O left.
fn complete_metadata(
    entries: &mut [Entry],
    path: &Path,
    workers: usize,
    stop: &AtomicBool,
    stats: &mut Stats,
) {
    let mut pending = 0usize;
    for e in entries.iter_mut() {
        if e.cached.is_some() {
            stats.batched += 1;
        } else if e.attrs & 0x410 == 0 {
            pending += 1;
        }
    }
    if pending == 0 {
        return;
    }
    let read = |slice: &mut [Entry]| {
        for e in slice {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            if e.attrs & 0x410 == 0 && e.cached.is_none() {
                e.cached = measure(&path.join(&e.name), e.len)
            }
        }
    };
    let lanes = workers.min(pending / 8);
    if lanes <= 1 {
        read(entries);
    } else {
        let chunk = entries.len().div_ceil(lanes);
        std::thread::scope(|scope| {
            let mut slices = entries.chunks_mut(chunk);
            let first = slices.next().unwrap();
            for slice in slices {
                scope.spawn(move || read(slice));
            }
            read(first);
        });
    }
}

// Live rows keep their own sizes. Only identities need to wait for the
// parallel index reader. Ordinary scans can account for hard links immediately.
struct Identity {
    row: usize,
    volume: u32,
    key: u64,
}

fn account(row: &mut Row, ids: &mut FileIds<'_>, stats: &mut Stats, vol: u32, key: u64) {
    if let Some(i) = ids.index.filter(|i| i.serial == vol) {
        if i.lookup(key, row.logical) == Some(row.allocated) {
            stats.verified += 1;
            // A parent's immediate files are contiguous in insertion order.
            if ids.last_hit != Some(row.parent) {
                ids.last_hit = Some(row.parent);
                stats.indexed_dirs += 1;
            }
        }
    }
    if !ids.insert(vol, key) {
        row.allocated = 0;
        row.flags |= 8;
        stats.aliases += 1;
    }
    stats.allocated = stats.allocated.saturating_add(row.allocated);
}

fn reconcile(
    nodes: &mut [Node],
    pending: &[Identity],
    index: Option<&ntfs::Index>,
    stats: &mut Stats,
    stop: &AtomicBool,
) -> Result<(), String> {
    let mut ids = FileIds::new(index);
    for chunk in pending.chunks(1024) {
        if stop.load(Ordering::Relaxed) {
            return Err("扫描已取消".into());
        }
        for &Identity { row, volume, key } in chunk {
            let row = &mut nodes[row].row;
            account(row, &mut ids, stats, volume, key);
        }
    }
    Ok(())
}

type Snapshot = ([u8; 56], ntfs::Index);

/// The desktop worker opts into USN snapshots. Ordinary scans bypass both caches.
#[derive(Default)]
pub struct ScanSession {
    cached: Option<Snapshot>,
    #[cfg(windows)]
    enabled: bool,
    #[cfg(windows)]
    memory: Option<usn::Store>,
    #[cfg(windows)]
    checkpoint: Option<Vec<u8>>,
    #[cfg(windows)]
    saved: Option<Instant>,
}

impl ScanSession {
    #[cfg(windows)]
    pub fn incremental() -> Self {
        Self {
            enabled: true,
            ..Self::default()
        }
    }
    #[cfg(windows)]
    pub fn take_checkpoint(&mut self) -> Option<Vec<u8>> {
        self.checkpoint.take()
    }
    pub fn scan(
        &mut self,
        root: PathBuf,
        bulk: bool,
        stop: &AtomicBool,
        notify: impl FnMut(&Stats),
    ) -> Result<Report, String> {
        scan_inner(root, bulk, stop, notify, true, self)
    }
}

pub fn scan(
    root: PathBuf,
    bulk: bool,
    stop: &AtomicBool,
    notify: impl FnMut(&Stats),
) -> Result<Report, String> {
    ScanSession::default().scan(root, bulk, stop, notify)
}
fn scan_inner(
    root: PathBuf,
    bulk: bool,
    stop: &AtomicBool,
    mut notify: impl FnMut(&Stats),
    optimized: bool,
    session: &mut ScanSession,
) -> Result<Report, String> {
    let start = Instant::now();
    if stop.load(Ordering::Relaxed) {
        return Err("扫描已取消".into());
    }
    if !root.is_absolute() {
        return Err("请使用绝对路径".into());
    }
    let m = fs::symlink_metadata(&root).map_err(|e| e.to_string())?;
    if !m.is_dir() || link(&m) {
        return Err("请选择实际目录，不能以链接或联接点为起点".into());
    }
    let mut stats = Stats {
        mode: if bulk {
            "正在读取 NTFS 索引"
        } else {
            "批量目录扫描"
        }
        .into(),
        ..Default::default()
    };
    notify(&stats);
    let check = || {
        if stop.load(Ordering::Relaxed) {
            Err("扫描已取消".to_owned())
        } else {
            Ok(())
        }
    };
    check()?;
    let mut nodes = vec![Node {
        row: Row {
            name: root.display().to_string(),
            folder: true,
            ..Default::default()
        },
        kids: vec![],
    }];
    let mut tick = Instant::now();
    let workers = std::thread::available_parallelism()
        .map_or(2, usize::from)
        .min(8);
    #[cfg(windows)]
    let journal = if bulk && session.enabled {
        session.checkpoint = None;
        usn::Journal::begin(&root, stop, &mut session.memory)
    } else {
        None
    };
    #[cfg(windows)]
    let using_usn = journal.is_some();
    #[cfg(not(windows))]
    let using_usn = false;
    check()?;
    std::thread::scope(|scope| -> Result<(), String> {
        // A raw volume can omit live entries even when the parent ID and
        // sequence match. Always enumerate live paths under the current token.
        // Build the NTFS accelerator concurrently, then reconcile in DFS order.
        // A cached snapshot only accelerates identity checks. Re-open the
        // volume with the caller's token on every scan and match its geometry.
        #[cfg(windows)]
        let (cached, job) = match (bulk && !using_usn)
            .then(|| ntfs::volume::open(&root, stop))
            .flatten()
        {
            Some((file, info)) => {
                let key = ntfs::volume::fingerprint(&info);
                match session.cached.take().filter(|(k, _)| *k == key) {
                    Some(existing) => (Some(existing), None),
                    None => (
                        None,
                        Some(scope.spawn(move || {
                            ntfs::volume::build(file, info, stop).map(|idx| (key, idx))
                        })),
                    ),
                }
            }
            None => (None, None),
        };
        #[cfg(not(windows))]
        let (cached, job) = (
            None::<Snapshot>,
            None::<std::thread::ScopedJoinHandle<'_, Option<Snapshot>>>,
        );
        #[cfg(windows)]
        if let Some(j) = journal.as_ref() {
            stats.mode = format!("NTFS 快速树 · {}", j.mode);
            notify(&stats);
        }
        if bulk && !using_usn && job.is_none() {
            stats.mode = if cached.is_some() {
                "NTFS 快速树（会话缓存）"
            } else {
                "索引不可用，已回退目录枚举"
            }
            .into();
            notify(&stats);
        }

        let mut stack = vec![(root, 0usize)];
        let mut pending = Vec::new();
        let mut ids = FileIds::new(cached.as_ref().map(|(_, idx)| idx));
        #[cfg(windows)]
        let mut reader = readahead::Reader::new(journal.as_ref(), scope, stop, workers);

        while let Some((path, parent)) = stack.pop() {
            check()?;
            #[cfg(windows)]
            let fast = if optimized {
                reader.next(&path, parent, &stack)
            } else {
                None
            };
            #[cfg(not(windows))]
            let fast: Option<Vec<Entry>> = None;
            check()?;
            let mut entries = if let Some(list) = fast {
                list
            } else {
                let iter = match fs::read_dir(&path) {
                    Ok(it) => it,
                    Err(e) if parent == 0 => return Err(e.to_string()),
                    Err(_) => {
                        nodes[parent].row.flags |= 1;
                        issue(&mut stats, &path);
                        continue;
                    }
                };
                let mut list = Vec::new();
                for item in iter {
                    check()?;
                    let Ok(entry) = item else {
                        nodes[parent].row.flags |= 1;
                        issue(&mut stats, &path);
                        continue;
                    };
                    let Ok(meta) = entry.metadata() else {
                        nodes[parent].row.flags |= 1;
                        issue(&mut stats, &entry.path());
                        continue;
                    };
                    let attrs = if link(&meta) {
                        1024
                    } else if meta.is_dir() {
                        16
                    } else if meta.is_file() {
                        0
                    } else {
                        1024
                    };
                    list.push(Entry {
                        name: entry.file_name(),
                        attrs,
                        len: meta.len(),
                        modified: meta
                            .modified()
                            .ok()
                            .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
                            .map_or(0, |d| d.as_secs()),
                        cached: None,
                    });
                }
                list.sort_unstable_by(|a, b| a.name.cmp(&b.name));
                list
            };
            nodes.reserve(entries.len());
            nodes[parent].kids.reserve(entries.len());
            for batch in entries.chunks_mut(1024) {
                check()?;
                complete_metadata(
                    batch,
                    &path,
                    if optimized { workers } else { 1 },
                    stop,
                    &mut stats,
                );
                for entry in batch {
                    check()?;
                    if entry.attrs & 1024 != 0 {
                        nodes[parent].row.flags |= 4;
                        stats.skipped += 1;
                        continue;
                    }
                    let id = nodes.len();
                    let mut row = Row {
                        id,
                        parent,
                        folder: entry.is_dir(),
                        // Directory timestamps in Windows enumeration can lag behind direct metadata.
                        modified: if entry.is_dir() { 0 } else { entry.modified },
                        ..Default::default()
                    };
                    if row.folder {
                        stats.folders += 1;
                        stack.push((path.join(&entry.name), id))
                    } else {
                        row.files = 1;
                        row.logical = entry.len;
                        stats.files += 1;
                        if let Some((vol, key, size)) = entry.cached {
                            row.allocated = size;
                            if job.is_some() {
                                pending.push(Identity {
                                    row: id,
                                    volume: vol,
                                    key,
                                });
                            } else {
                                account(&mut row, &mut ids, &mut stats, vol, key);
                            }
                        } else {
                            row.flags |= 2;
                            stats.estimated += 1;
                            row.allocated = row.logical;
                            stats.allocated = stats.allocated.saturating_add(row.allocated);
                        }
                        stats.logical = stats.logical.saturating_add(row.logical);
                    }
                    row.name = std::mem::take(&mut entry.name)
                        .into_string()
                        .unwrap_or_else(|name| name.to_string_lossy().into_owned());
                    nodes.push(Node { row, kids: vec![] });
                    nodes[parent].kids.push(id);
                }
                if tick.elapsed().as_millis() >= 160 {
                    stats.elapsed = start.elapsed().as_millis() as u64;
                    notify(&stats);
                    tick = Instant::now()
                }
            }
        }

        #[cfg(windows)]
        drop(reader);
        check()?;
        drop(ids);
        if let Some(job) = job {
            let snapshot = job.join().ok().flatten();
            check()?;
            stats.mode = if snapshot.is_some() {
                "NTFS 快速树"
            } else {
                "索引不可用，已回退目录枚举"
            }
            .into();
            reconcile(
                &mut nodes,
                &pending,
                snapshot.as_ref().map(|(_, i)| i),
                &mut stats,
                stop,
            )?;
            session.cached = snapshot;
        } else if cached.is_some() {
            session.cached = cached;
        }

        Ok(())
    })?;

    let mut order = Vec::new();
    for i in (0..nodes.len()).rev() {
        check()?;
        if nodes[i].kids.len() > 1 {
            order.push((i, std::mem::take(&mut nodes[i].kids)))
        }
        if i != 0 {
            let (before, after) = nodes.split_at_mut(i);
            let r = &after[0].row;
            let p = &mut before[r.parent].row;
            p.flags |= r.flags & 7;
            p.files += r.files;
            p.logical = p.logical.saturating_add(r.logical);
            p.allocated = p.allocated.saturating_add(r.allocated);
        }
    }
    // Independent child lists are ordered in parallel once sizes are final.
    let sort = |lists: &mut [(usize, Vec<usize>)]| {
        for (_, kids) in lists {
            if stop.load(Ordering::Relaxed) {
                return;
            }
            kids.sort_unstable_by(|&a, &b| {
                nodes[b]
                    .row
                    .allocated
                    .cmp(&nodes[a].row.allocated)
                    .then_with(|| nodes[a].row.name.cmp(&nodes[b].row.name))
            });
        }
    };
    if optimized && order.len() >= 128 && workers > 1 {
        let chunk = order.len().div_ceil(workers);
        std::thread::scope(|scope| {
            for lists in order.chunks_mut(chunk) {
                scope.spawn(move || sort(lists));
            }
        });
    } else {
        sort(&mut order)
    }
    check()?;
    for (i, kids) in order {
        nodes[i].kids = kids
    }

    #[cfg(windows)]
    if let Some(j) = journal {
        check()?;
        j.finish(session, &mut stats);
        check()?;
    }
    stats.elapsed = start.elapsed().as_millis() as u64;
    Ok(Report {
        stats,
        nodes,
        search: Default::default(),
        index: Default::default(),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paged_file_ids_match_full_keys_across_slot_reuse_and_volumes() {
        let mut ids = FileIds::new(None);
        let mut full = HashSet::new();
        for _ in 0..3 {
            for volume in [7, 19, 7] {
                for sequence in [0u64, 65_535, 1, 2, 65_535] {
                    for slot in [0, 1, 4095, 4096, 2_097_151, 2_097_152, (1 << 48) - 1] {
                        let id = sequence << 48 | slot;
                        assert_eq!(ids.insert(volume, id), full.insert((volume, id)));
                    }
                }
            }
        }
        assert_eq!(ids.pages.len(), 512);
        assert_eq!(ids.pages.iter().flatten().count(), 3);
    }

    #[test]
    fn tree_and_cancel() {
        let root = std::env::temp_dir().join(format!(
            "orbit-fixture-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("子目录")).unwrap();
        let file = root.join("sample");
        fs::write(&file, b"abc").unwrap();
        fs::hard_link(&file, root.join("子目录/alias")).unwrap();
        let result = scan(root.clone(), false, &AtomicBool::new(false), |_| {}).unwrap();
        assert_eq!(
            (
                result.stats.files,
                result.stats.logical,
                result.stats.aliases
            ),
            (2, 6, 1)
        );
        assert_eq!(result.page(0, 0, "子").unwrap().items[0].files, 1);
        assert!(scan(root.clone(), false, &AtomicBool::new(true), |_| {}).is_err());
        fs::remove_file(root.join("子目录/alias")).unwrap();
        fs::remove_file(file).unwrap();
        fs::remove_dir(root.join("子目录")).unwrap();
        fs::remove_dir(root).unwrap();
    }
}

#[cfg(all(test, windows))]
mod parity {
    use super::*;

    // The reference path issues one handle query per file. Compare all node
    // data and the exact order, not just totals that could mask misattribution.
    #[test]
    fn readahead_keeps_dfs_order_and_hard_link_ownership() {
        let root = std::env::temp_dir().join(format!(
            "orbit-order-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        for i in 0..24 {
            let dir = root.join(format!("目录-{i:02}"));
            fs::create_dir(&dir).unwrap();
            for j in 0..3 {
                let leaf = dir.join(format!("子目录-{j}"));
                fs::create_dir(&leaf).unwrap();
                fs::write(leaf.join("内容.txt"), vec![1; 50 + i + j]).unwrap();
            }
        }
        let owner = root.join("目录-00/子目录-1/内容.txt");
        for i in 1..24 {
            fs::hard_link(&owner, root.join(format!("目录-{i:02}/子目录-2/alias"))).unwrap();
        }
        // Exceed the speculative budget halfway through a subtree.
        let wide = root.join("目录-17/子目录-1");
        for i in 0..1030 {
            fs::write(wide.join(format!("item{i:04}")), [i as u8; 7]).unwrap();
        }
        let stop = AtomicBool::new(false);
        let reference = scan_inner(
            root.clone(),
            false,
            &stop,
            |_| {},
            false,
            &mut ScanSession::default(),
        )
        .unwrap();
        for bulk in [false, true, false] {
            let report = scan(root.clone(), bulk, &stop, |_| {}).unwrap();
            assert_eq!(report.stats.aliases, 23);
            assert_eq!((report.stats.files, report.stats.folders), (1125, 96));
            assert_eq!(report.stats.estimated, 0);
            assert_eq!(report.stats.batched, 1125);
            assert_eq!(report.nodes.len(), reference.nodes.len());
            for (x, y) in report.nodes.iter().zip(&reference.nodes) {
                assert_eq!(x.row, y.row);
                assert_eq!(x.kids, y.kids);
            }
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn multi_page_scan_matches_handles() {
        let dir = std::env::current_dir()
            .unwrap()
            .join(format!("fixture-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        for i in 0..540 {
            fs::write(
                dir.join(format!("长文件名-🌙-{i:04}.txt")),
                vec![8u8; i * 9],
            )
            .unwrap()
        }
        fs::hard_link(dir.join("长文件名-🌙-0520.txt"), dir.join("alias")).unwrap();
        let stop = AtomicBool::new(false);
        let slow = scan_inner(
            dir.clone(),
            false,
            &stop,
            |_| {},
            false,
            &mut ScanSession::default(),
        )
        .unwrap();
        let fast = scan(dir.clone(), false, &stop, |_| {}).unwrap();
        eprintln!(
            "reference={}ms batch={}ms hits={}",
            slow.stats.elapsed, fast.stats.elapsed, fast.stats.batched
        );
        assert_eq!(fast.stats.batched, 541);
        assert_eq!(fast.stats.aliases, 1);
        assert_eq!(fast.page(0, 500, "").unwrap().items.len(), 41);
        assert_eq!(fast.nodes.len(), slow.nodes.len());
        for (a, b) in fast.nodes.iter().zip(&slow.nodes) {
            assert_eq!(
                (&a.row.name, a.row.logical, a.row.allocated),
                (&b.row.name, b.row.logical, b.row.allocated),
                "{}",
                a.row.name
            );
        }
        for entry in fs::read_dir(&dir).unwrap() {
            fs::remove_file(entry.unwrap().path()).unwrap()
        }
        fs::remove_dir(dir).unwrap();
    }
}

#[cfg(test)]
#[test]
fn parallel_order_and_pagination() {
    let path = std::env::current_dir()
        .unwrap()
        .join(format!("order-{}", std::process::id()));
    fs::create_dir(&path).unwrap();
    for i in 0..135 {
        let child = path.join(format!("node{i:03}"));
        fs::create_dir(&child).unwrap();
        for name in ["B", "A"] {
            fs::write(child.join(name), [1; 64]).unwrap()
        }
    }
    let stop = AtomicBool::new(false);
    let report = scan(path.clone(), true, &stop, |_| {}).unwrap();
    assert_eq!(report.stats.files, 270);
    assert_eq!(report.stats.logical, 270 * 64);
    assert_eq!(report.page(0, 100, "").unwrap().items.len(), 35);
    for node in &report.nodes {
        if node.row.folder && node.row.id != 0 {
            assert_eq!(report.page(node.row.id, 0, "").unwrap().items[0].name, "A");
            let child = path.join(&node.row.name);
            for name in ["A", "B"] {
                fs::remove_file(child.join(name)).unwrap()
            }
            fs::remove_dir(child).unwrap();
        }
    }
    fs::remove_dir(path).unwrap();
}

#[test]
fn filters_and_sort_cover_the_entire_directory_before_paging() {
    let mut nodes = vec![Node::default()];
    for id in 1..=205 {
        nodes[0].kids.push(id);
        nodes.push(Node {
            row: Row {
                id,
                name: format!("Item{id:03}"),
                folder: id % 2 == 0,
                allocated: 206 - id as u64,
                logical: id as u64,
                flags: if id == 204 { 2 } else { 0 },
                ..Default::default()
            },
            kids: vec![],
        });
    }
    let report = Report {
        search: Default::default(),
        index: Default::default(),
        nodes,
        stats: Stats::default(),
    };
    let p = report
        .query(0, 100, "ITEM", "file", "logical", false)
        .unwrap();
    let ptr = report.index.lock().unwrap().as_ref().unwrap().ids.as_ptr();
    let first = report
        .query(0, 0, "item", "file", "logical", false)
        .unwrap();
    assert_eq!(first.items.len(), 100);
    assert_eq!(
        ptr,
        report.index.lock().unwrap().as_ref().unwrap().ids.as_ptr()
    );
    report.page(0, 0, "").unwrap();
    assert_eq!(
        ptr,
        report.index.lock().unwrap().as_ref().unwrap().ids.as_ptr()
    );
    let mut index = report.index.lock().unwrap().take().unwrap();
    assert!(index.fits());
    index.ids = Vec::with_capacity(QUERY_CACHE_BYTES / std::mem::size_of::<usize>() + 1);
    assert!(!index.fits());
    assert_eq!(p.total, 103);
    assert_eq!(p.items[0].id, 5);
    assert_eq!(
        report
            .query(0, 0, "", "folder", "name", false)
            .unwrap()
            .items[0]
            .id,
        204
    );
    assert_eq!(
        report
            .query(0, 0, "", "issue", "allocated", false)
            .unwrap()
            .items
            .len(),
        1
    );
    assert_eq!(
        report
            .query(0, 0, "", "all", "allocated", true)
            .unwrap()
            .items[0]
            .id,
        205
    );
}
