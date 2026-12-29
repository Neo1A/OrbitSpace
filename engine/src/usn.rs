//! Per-volume, user-protected directory index. USN is an invalidation log,
//! never a source of paths. All hits require a fresh live directory handle.
use super::{ntfs::volume, Entry};
use std::{
    collections::{HashMap, HashSet},
    ffi::c_void,
    fs::File,
    io::Read,
    os::windows::io::AsRawHandle,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
        Mutex,
    },
};

pub const LIMIT: usize = 128 << 20;
const MAGIC: &[u8] = b"ORBUSN03";
#[repr(C)]
struct Blob {
    size: u32,
    data: *mut u8,
}
#[link(name = "crypt32")]
extern "system" {
    fn CryptProtectData(
        input: *const Blob,
        desc: *const u16,
        extra: *const Blob,
        res: *mut c_void,
        prompt: *mut c_void,
        flags: u32,
        out: *mut Blob,
    ) -> i32;
    fn CryptUnprotectData(
        input: *const Blob,
        desc: *mut *mut u16,
        extra: *const Blob,
        res: *mut c_void,
        prompt: *mut c_void,
        flags: u32,
        out: *mut Blob,
    ) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn LocalFree(data: *mut u8) -> *mut u8;
}
fn protect(data: &[u8], encrypt: bool) -> Option<Vec<u8>> {
    use std::ptr::{null, null_mut};
    if data.is_empty() || data.len() > LIMIT {
        return None;
    }
    let input = Blob {
        size: data.len() as u32,
        data: data.as_ptr().cast_mut(),
    };
    let mut out = Blob {
        size: 0,
        data: null_mut(),
    };
    // DPAPI current-user scope, no UI. Copy before releasing Windows memory.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(&input, null(), null(), null_mut(), null_mut(), 1, &mut out)
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null_mut(),
                null_mut(),
                1,
                &mut out,
            )
        };
        if ok == 0 || out.data.is_null() {
            return None;
        }
        let result = (out.size as usize <= LIMIT)
            .then(|| std::slice::from_raw_parts(out.data, out.size as usize).to_vec());
        LocalFree(out.data);
        result
    }
}
pub fn path() -> Option<PathBuf> {
    let root = PathBuf::from(std::env::var_os("LOCALAPPDATA")?);
    root.is_absolute()
        .then(|| root.join("OrbitSpace").join("volume-v1.bin"))
}
fn ioctl(f: &File, code: u32, input: &[u8], out: &mut [u8]) -> Option<usize> {
    let mut n = 0;
    let ok = unsafe {
        volume::DeviceIoControl(
            f.as_raw_handle(),
            code,
            input.as_ptr(),
            input.len() as u32,
            out.as_mut_ptr(),
            out.len() as u32,
            &mut n,
            std::ptr::null_mut(),
        )
    };
    (ok != 0 && n as usize <= out.len()).then_some(n as usize)
}
fn q(b: &[u8], p: usize) -> Option<u64> {
    Some(u64::from_le_bytes(b.get(p..p + 8)?.try_into().ok()?))
}
fn d(b: &[u8], p: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(p..p + 4)?.try_into().ok()?))
}
#[derive(Clone, Copy, Default)]
struct Cursor {
    serial: u64,
    journal: u64,
    next: u64,
}
fn query(f: &File, serial: u64) -> Option<(Cursor, u64)> {
    let mut buf = [0; 128];
    if ioctl(f, 0x900f4, &[], &mut buf)? < 56 {
        return None;
    }
    Some((
        Cursor {
            serial,
            journal: q(&buf, 0)?,
            next: q(&buf, 16)?,
        },
        q(&buf, 8)?.max(q(&buf, 24)?),
    ))
}
impl Cursor {
    fn valid(self, now: Self, floor: u64) -> bool {
        self.serial == now.serial
            && self.journal == now.journal
            && self.next >= floor
            && self.next <= now.next
    }
}
#[derive(Default)]
struct Dirty {
    dirs: HashSet<u64>,
    files: HashSet<u64>,
    count: usize,
}
impl Dirty {
    fn parse(&mut self, mut data: &[u8]) -> Option<()> {
        while !data.is_empty() {
            let n = d(data, 0)? as usize;
            if n < 60 || !n.is_multiple_of(8) || data.get(4..6)? != [2, 0] || self.count >= 250_000
            {
                return None;
            }
            let rec = data.get(..n)?;
            let id = q(rec, 8)?;
            self.dirs.insert(q(rec, 16)?);
            self.dirs.insert(id);
            self.files.insert(id);
            self.count += 1;
            data = &data[n..];
        }
        Some(())
    }
    fn read(f: &File, old: Cursor, now: Cursor, floor: u64, stop: &AtomicBool) -> Option<Self> {
        if !old.valid(now, floor) || now.next - old.next > 64 << 20 {
            return None;
        }
        let mut dirty = Self::default();
        let mut start = old.next;
        let mut buf = vec![0; 256 << 10];
        while start < now.next {
            if stop.load(Relaxed) {
                return None;
            }
            let mut input = [0; 40];
            input[..8].copy_from_slice(&start.to_le_bytes());
            input[8..12].fill(255);
            input[32..].copy_from_slice(&now.journal.to_le_bytes());
            let n = ioctl(f, 0x900bb, &input, &mut buf)?;
            let next = q(&buf[..n], 0)?;
            if next <= start {
                return None;
            }
            dirty.parse(&buf[8..n])?;
            start = next;
        }
        let (end, min) = query(f, now.serial)?;
        now.valid(end, min).then_some(dirty)
    }
}

type Map = HashMap<u64, Vec<u8>>;
#[derive(Default)]
pub(super) struct Store {
    cursor: Cursor,
    rows: Map,
}
impl Store {
    fn decode(b: &[u8]) -> Option<Self> {
        if b.get(..8)? != MAGIC || b.len() > LIMIT {
            return None;
        }
        let cursor = Cursor {
            serial: q(b, 8)?,
            journal: q(b, 16)?,
            next: q(b, 24)?,
        };
        let mut b = &b[32..];
        let mut rows = Map::new();
        while !b.is_empty() {
            let id = q(b, 0)?;
            let size = d(b, 8)? as usize;
            if size < 8
                || rows.len() >= 500_000
                || rows.insert(id, b.get(12..12 + size)?.to_vec()).is_some()
            {
                return None;
            }
            b = &b[12 + size..];
        }
        Some(Self { cursor, rows })
    }
    fn encode(&self) -> Option<Vec<u8>> {
        let mut out = MAGIC.to_vec();
        for v in [self.cursor.serial, self.cursor.journal, self.cursor.next] {
            out.extend(v.to_le_bytes())
        }
        for (&id, b) in &self.rows {
            if out.len() + 12 + b.len() > LIMIT {
                return None;
            }
            out.extend(id.to_le_bytes());
            out.extend((b.len() as u32).to_le_bytes());
            out.extend(b);
        }
        Some(out)
    }
    fn load() -> Option<Self> {
        let mut b = vec![];
        File::open(path()?)
            .ok()?
            .take(LIMIT as u64 + 1)
            .read_to_end(&mut b)
            .ok()?;
        Self::decode(&protect(&b, false)?)
    }
}

fn pack(time: u64, entries: &[Entry]) -> Option<Vec<u8>> {
    let mut b = time.to_le_bytes().to_vec();
    for e in entries {
        let name = e.name.to_str()?.as_bytes();
        let (_, id, size) = match e.cached {
            Some(v) => v,
            None if e.attrs & 0x410 != 0 => (0, 0, 0),
            _ => return None, // retry exceptional files live
        };
        b.extend(e.attrs.to_le_bytes());
        b.extend(e.len.to_le_bytes());
        b.extend(id.to_le_bytes());
        b.extend(size.to_le_bytes());
        b.extend(e.modified.to_le_bytes());
        b.extend(u16::try_from(name.len()).ok()?.to_le_bytes());
        b.extend(name);
    }
    Some(b)
}
fn unpack(mut b: &[u8], serial: u32, time: u64, dirty: &Dirty, limit: usize) -> Option<Vec<Entry>> {
    if q(b, 0)? != time {
        return None;
    }
    b = &b[8..];
    let mut rows = vec![];
    while !b.is_empty() {
        if rows.len() >= limit {
            return None;
        }
        let attrs = d(b, 0)?;
        let len = q(b, 4)?;
        let id = q(b, 12)?;
        let size = q(b, 20)?;
        let n = u16::from_le_bytes(b.get(36..38)?.try_into().ok()?) as usize;
        let name = std::str::from_utf8(b.get(38..38 + n)?).ok()?;
        if matches!(name, "" | "." | "..")
            || name.contains(['/', '\\', ':', '\0'])
            || name.len() > 1020
        {
            return None;
        }
        let cached = if attrs & 0x410 == 0 {
            if id == 0 || dirty.files.contains(&id) || attrs & 0x5e10 != 0 {
                return None;
            }
            Some((serial, id, size))
        } else {
            None
        };
        rows.push(Entry {
            modified: q(b, 28)?,
            name: name.into(),
            attrs,
            len,
            cached,
        });
        b = &b[38 + n..];
    }
    Some(rows)
}
pub(super) struct Journal {
    store: Store,
    dirty: Dirty,
    added: Mutex<Map>,
    pub mode: &'static str,
    hits: AtomicU64,
    files: AtomicU64,
}
impl Journal {
    pub fn begin(root: &Path, stop: &AtomicBool, memory: &mut Option<Store>) -> Option<Self> {
        let (file, info) = volume::open(root, stop)?;
        let (now, floor) = query(&file, q(&info, 0)?)?;
        let from_memory = memory.is_some();
        let previous = memory.take().or_else(Store::load);
        let (mut store, dirty, mode) = match previous
            .and_then(|s| Some((Dirty::read(&file, s.cursor, now, floor, stop)?, s)))
        {
            Some((d, s)) => (
                s,
                d,
                if from_memory {
                    "USN 增量"
                } else {
                    "USN 恢复"
                },
            ),
            None => (Store::default(), Dirty::default(), "USN 建库"),
        };
        // Capture the journal boundary BEFORE traversal. Concurrent changes are
        // intentionally replayed next time, even if this scan already observed them.
        store.cursor = now;
        store.rows.retain(|id, _| !dirty.dirs.contains(id));
        // Invalidate every parent of a changed hard link, even if it is currently
        // inaccessible and won't be looked up until a later scan.
        if !dirty.files.is_empty() {
            store
                .rows
                .retain(|_, b| split(b).is_some_and(|(_, body)| clean(body, &dirty)));
        }
        Some(Self {
            store,
            dirty,
            mode,
            added: Mutex::default(),
            hits: AtomicU64::new(0),
            files: AtomicU64::new(0),
        })
    }
    pub fn get(
        &self,
        path: &Path,
        id: u64,
        vol: u32,
        time: u64,
        limit: usize,
    ) -> Option<Vec<Entry>> {
        if vol != self.store.cursor.serial as u32 || id == 0 {
            return None;
        }
        let (stored, body) = split(self.store.rows.get(&id)?)?;
        if stored != path.as_os_str().as_encoded_bytes() {
            return None;
        }
        let rows = unpack(body, vol, time, &self.dirty, limit)?;
        self.hits.fetch_add(1, Relaxed);
        self.files.fetch_add(
            rows.iter().filter(|e| e.cached.is_some()).count() as u64,
            Relaxed,
        );
        Some(rows)
    }
    pub fn put(&self, path: &Path, id: u64, vol: u32, time: u64, rows: &[Entry]) {
        if id != 0 && vol == self.store.cursor.serial as u32 {
            if let Some(b) = pack(time, rows) {
                let p = path.as_os_str().as_encoded_bytes();
                let mut encoded = Vec::with_capacity(4 + p.len() + b.len());
                encoded.extend((p.len() as u32).to_le_bytes());
                encoded.extend(p);
                encoded.extend(b);
                self.added.lock().unwrap().insert(id, encoded);
            }
        }
    }
    pub fn finish(mut self, session: &mut super::ScanSession, stats: &mut super::Stats) {
        self.store.rows.extend(self.added.into_inner().unwrap());
        stats.verified = self.files.load(Relaxed);
        stats.indexed_dirs = self.hits.load(Relaxed);
        stats.mode = format!("NTFS 快速树 · {} · {} 条变更", self.mode, self.dirty.count);
        if self.mode == "USN 恢复" {
            session.saved = Some(std::time::Instant::now());
        } else if self.mode == "USN 建库"
            || session.saved.is_none_or(|t| t.elapsed().as_secs() >= 300)
        {
            session.checkpoint = self.store.encode().and_then(|b| protect(&b, true));
            if session.checkpoint.is_some() {
                session.saved = Some(std::time::Instant::now())
            } else {
                stats.mode.push_str(" · 未持久化")
            }
        }
        session.memory = Some(self.store);
    }
}
fn split(b: &[u8]) -> Option<(&[u8], &[u8])> {
    let n = d(b, 0)? as usize;
    b.get(4..)?.split_at_checked(n)
}
fn clean(b: &[u8], dirty: &Dirty) -> bool {
    let Some(mut b) = b.get(8..) else {
        return false;
    };
    while !b.is_empty() {
        let Some(id) = q(b, 12) else { return false };
        if dirty.files.contains(&id) || b.len() < 38 {
            return false;
        }
        let len = u16::from_le_bytes([b[36], b[37]]) as usize;
        let Some(next) = b.get(38 + len..) else {
            return false;
        };
        b = next;
    }
    true
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn same_reference_and_timestamp_do_not_cross_paths() {
        let mut j = Journal {
            store: Store::default(),
            dirty: Dirty::default(),
            added: Mutex::default(),
            mode: "",
            hits: AtomicU64::new(0),
            files: AtomicU64::new(0),
        };
        j.put(Path::new("A"), 1, 0, 42, &[]);
        j.store.rows = std::mem::take(j.added.get_mut().unwrap());
        assert!(j.get(Path::new("B"), 1, 0, 42, 20).is_none());
        assert!(j.get(Path::new("A"), 1, 0, 42, 20).is_some());
    }
    #[test]
    fn journal_gap_reset_and_rewind() {
        let c = Cursor {
            serial: 1,
            journal: 2,
            next: 10,
        };
        assert!(c.valid(c, 10));
        assert!(!c.valid(c, 11));
        assert!(!c.valid(Cursor { journal: 3, ..c }, 0));
        assert!(!c.valid(Cursor { serial: 3, ..c }, 0));
        assert!(!c.valid(Cursor { next: 9, ..c }, 0));
    }
    #[test]
    fn changes_invalidate_both_names_and_other_hard_links() {
        let mut dirty = Dirty::default();
        let mut b = [0u8; 128];
        for (r, id) in b.chunks_mut(64).zip([4, 5]) {
            r[0] = 64;
            r[4] = 2;
            r[8] = 8;
            r[16] = id;
        }
        dirty.parse(&b).unwrap();
        assert!(dirty.dirs.contains(&4) && dirty.dirs.contains(&5));
        let data = pack(
            42,
            &[Entry {
                modified: 42,
                name: "样本".into(),
                attrs: 0,
                len: 2,
                cached: Some((1, 8, 16)),
            }],
        )
        .unwrap();
        assert!(!clean(&data, &dirty));
        assert!(unpack(&data, 1, 42, &dirty, 8).is_none());
        assert_eq!(
            unpack(&data, 1, 42, &Dirty::default(), 8).unwrap()[0].name,
            "样本"
        );
        assert!(unpack(&data, 1, 43, &Dirty::default(), 8).is_none());
        b[4] = 3;
        assert!(dirty.parse(&b).is_none());
        assert!(dirty.parse(&b[..20]).is_none());
    }
    #[test]
    fn broken_or_duplicate_directory_records_are_not_reused() {
        let mut store = Store::default();
        store.rows.insert(42, vec![0; 8]);
        let bytes = store.encode().unwrap();
        for end in (0..32).chain(33..bytes.len()) {
            assert!(Store::decode(&bytes[..end]).is_none());
        }
        let mut duplicate = bytes.clone();
        duplicate.extend_from_slice(&bytes[32..]);
        assert!(Store::decode(&duplicate).is_none());
        let mut oversized = bytes.clone();
        oversized[40..44].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(Store::decode(&oversized).is_none());
        let mut wrong_version = bytes;
        wrong_version[0] ^= 1;
        assert!(Store::decode(&wrong_version).is_none());
    }

    #[test]
    fn journal_boundaries_and_invalid_cached_names() {
        let before = Cursor {
            serial: 4,
            journal: 6,
            next: 80,
        };
        let after = Cursor {
            next: 120,
            ..before
        };
        assert!(before.valid(after, 80));
        assert!(!before.valid(after, 81));
        assert!(!before.valid(
            Cursor {
                journal: 7,
                ..after
            },
            0
        ));
        assert!(!before.valid(Cursor { serial: 5, ..after }, 0));
        let mut data = pack(
            42,
            &[Entry {
                modified: 42,
                name: "abc".into(),
                attrs: 0,
                len: 2,
                cached: Some((1, 2, 4)),
            }],
        )
        .unwrap();
        assert!(unpack(&data, 1, 42, &Dirty::default(), 0).is_none());
        assert!(unpack(&data, 1, 42, &Dirty::default(), 1).is_some());
        *data.last_mut().unwrap() = b'/';
        assert!(unpack(&data, 1, 42, &Dirty::default(), 1).is_none());
    }

    #[test]
    fn protected_snapshot_rejects_tampering_and_truncation() {
        let mut s = Store::default();
        s.rows.insert(1, vec![0; 8]);
        let b = s.encode().unwrap();
        let mut p = protect(&b, true).unwrap();
        let bytes = protect(&p, false).unwrap();
        assert_eq!(Store::decode(&bytes).unwrap().rows, s.rows);
        p[0] ^= 1;
        assert!(protect(&p, false).is_none());
        assert!(Store::decode(&b[..b.len() - 1]).is_none());
    }
}
