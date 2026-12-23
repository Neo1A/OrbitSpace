pub mod ntfs;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::disks;
#[cfg(not(windows))]
pub fn disks() -> Vec<Disk> {
    vec![]
}
use serde::Serialize;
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
#[derive(Default, Clone, Serialize)]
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
    pub indexed_dirs: u64,
    pub elapsed: u64,
    pub mode: String,
    pub examples: Vec<String>,
}
#[derive(Default, Clone, Serialize)]
pub struct Row {
    pub id: usize,
    pub name: String,
    pub folder: bool,
    pub logical: u64,
    pub allocated: u64,
    pub files: u64,
    pub parent: usize,
}
#[derive(Default)]
struct Node {
    row: Row,
    kids: Vec<usize>,
}
pub struct Report {
    pub stats: Stats,
    nodes: Vec<Node>,
}
#[derive(Serialize)]
pub struct Page {
    pub here: Row,
    pub items: Vec<Row>,
    pub total: usize,
    pub crumbs: Vec<Row>,
}
impl Report {
    pub fn page(&self, id: usize, offset: usize, filter: &str) -> Option<Page> {
        let n = self.nodes.get(id)?;
        let mut crumbs = vec![n.row.clone()];
        while crumbs.last()?.id != 0 {
            crumbs.push(self.nodes.get(crumbs.last()?.parent)?.row.clone())
        }
        crumbs.reverse();
        let q = filter.to_lowercase();
        if q.is_empty() {
            let total = n.kids.len();
            let items = n
                .kids
                .iter()
                .skip(offset)
                .take(100)
                .map(|&i| self.nodes[i].row.clone())
                .collect();
            return Some(Page {
                here: n.row.clone(),
                items,
                total,
                crumbs,
            });
        }
        let mut total = 0;
        let mut items = vec![];
        for &k in &n.kids {
            let r = &self.nodes[k].row;
            if !q.is_empty() && !r.name.to_lowercase().contains(&q) {
                continue;
            }
            if total >= offset && items.len() < 100 {
                items.push(r.clone())
            }
            total += 1;
        }
        Some(Page {
            here: n.row.clone(),
            items,
            total,
            crumbs,
        })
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
fn measure(path: &Path, _: u64, _: Option<&ntfs::Index>) -> Option<(u32, u64, u64, bool)> {
    use std::os::unix::fs::MetadataExt;
    let m = fs::symlink_metadata(path).ok()?;
    Some((m.dev() as u32, m.ino(), m.blocks() * 512, false))
}
#[cfg(windows)]
use windows::measure;
fn issue(stats: &mut Stats, path: &Path) {
    stats.errors += 1;
    if stats.examples.len() < 8 {
        stats.examples.push(path.display().to_string())
    }
}
struct Entry {
    name: std::ffi::OsString,
    attrs: u32,
    len: u64,
    cached: Option<(u32, u64, u64, bool)>,
}
pub fn scan(
    root: PathBuf,
    bulk: bool,
    stop: &AtomicBool,
    notify: impl FnMut(&Stats),
) -> Result<Report, String> {
    scan_inner(root, bulk, stop, notify, true)
}
fn scan_inner(
    root: PathBuf,
    bulk: bool,
    stop: &AtomicBool,
    mut notify: impl FnMut(&Stats),
    optimized: bool,
) -> Result<Report, String> {
    let start = Instant::now();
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
    #[cfg(windows)]
    let index = if bulk {
        ntfs::volume::load(&root, stop)
    } else {
        None
    };
    #[cfg(not(windows))]
    let index: Option<ntfs::Index> = None;
    if bulk {
        stats.mode = if index.is_some() {
            "NTFS 快速树"
        } else {
            "索引不可用，已回退目录枚举"
        }
        .into()
    }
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
    let mut stack = vec![(root, 0usize)];
    let mut ids = HashSet::new();
    let mut tick = Instant::now();
    let workers = std::thread::available_parallelism()
        .map_or(2, usize::from)
        .min(8);
    while let Some((path, parent)) = stack.pop() {
        check()?;
        #[cfg(windows)]
        let fast = if optimized {
            {
                let mut used = false;
                let rows = windows::listing(index.as_ref(), &mut used, &path, stop);
                stats.indexed_dirs += u64::from(used);
                rows
            }
        } else {
            None
        };
        #[cfg(not(windows))]
        let fast: Option<Vec<Entry>> = None;
        check()?;
        let mut entries = if let Some(list) = fast {
            stats.batched += list.iter().filter(|e| e.cached.is_some()).count() as u64;
            list
        } else {
            let iter = match fs::read_dir(&path) {
                Ok(it) => it,
                Err(e) if parent == 0 => return Err(e.to_string()),
                Err(_) => {
                    issue(&mut stats, &path);
                    continue;
                }
            };
            let mut list = Vec::new();
            for item in iter {
                check()?;
                let Ok(entry) = item else {
                    issue(&mut stats, &path);
                    continue;
                };
                let Ok(meta) = entry.metadata() else {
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
                    cached: None,
                });
            }
            list
        };
        // Deterministic hard-link ownership, independent of the I/O completion order.
        entries.sort_unstable_by(|a, b| a.name.cmp(&b.name));
        for batch in entries.chunks_mut(256) {
            check()?;
            let pending = batch
                .iter()
                .filter(|e| e.attrs & 0x410 == 0 && e.cached.is_none())
                .count();
            let lanes = if optimized && pending >= 16 {
                workers
            } else {
                1
            };
            let read = |entries: &mut [Entry]| {
                for e in entries {
                    if stop.load(Ordering::Relaxed) {
                        break;
                    }
                    if e.attrs & 0x410 != 0 {
                        continue;
                    }
                    if let Some((_, key, size, hit)) = &mut e.cached {
                        *hit = index.as_ref().and_then(|i| i.lookup(*key, e.len)) == Some(*size)
                    } else {
                        e.cached = measure(&path.join(&e.name), e.len, index.as_ref())
                    }
                }
            };
            if lanes > 1 {
                let chunk = batch.len().div_ceil(lanes);
                std::thread::scope(|scope| {
                    for slice in batch.chunks_mut(chunk) {
                        scope.spawn(move || read(slice));
                    }
                });
            } else {
                read(batch)
            }
            for entry in batch {
                check()?;
                if entry.attrs & 1024 != 0 {
                    stats.skipped += 1;
                    continue;
                }
                let id = nodes.len();
                let mut row = Row {
                    id,
                    parent,
                    name: entry.name.to_string_lossy().into_owned(),
                    folder: entry.attrs & 16 != 0,
                    ..Default::default()
                };
                if row.folder {
                    stats.folders += 1;
                    stack.push((path.join(&entry.name), id))
                } else {
                    row.files = 1;
                    row.logical = entry.len;
                    stats.files += 1;
                    if let Some((vol, key, size, hit)) = entry.cached {
                        if ids.insert((vol, key)) {
                            row.allocated = size
                        } else {
                            stats.aliases += 1
                        }
                        stats.verified += u64::from(hit);
                    } else {
                        stats.estimated += 1;
                        row.allocated = row.logical
                    }
                    stats.logical = stats.logical.saturating_add(row.logical);
                    stats.allocated = stats.allocated.saturating_add(row.allocated);
                }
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

    // Drop the high-water tracking structures before the sort.
    drop(index);
    drop(ids);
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

    stats.elapsed = start.elapsed().as_millis() as u64;
    Ok(Report { stats, nodes })
}
#[cfg(test)]
mod tests {
    use super::*;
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
        let slow = scan_inner(dir.clone(), false, &stop, |_| {}, false).unwrap();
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
