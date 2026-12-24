//! Read-only NTFS prefetch. All offsets come from validated volume geometry.
use super::{restore, Index};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    os::windows::io::AsRawHandle,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};
#[link(name = "kernel32")]
extern "system" {
    pub(crate) fn DeviceIoControl(
        h: *mut std::ffi::c_void,
        code: u32,
        input: *const u8,
        n: u32,
        out: *mut u8,
        len: u32,
        done: *mut u32,
        async_state: *mut u8,
    ) -> i32;
}
fn number(b: &[u8], at: usize, n: usize) -> Option<u64> {
    let mut v = [0; 8];
    v.get_mut(..n)?
        .copy_from_slice(b.get(at..at.checked_add(n)?)?);
    Some(u64::from_le_bytes(v))
}
fn runs(first: &mut [u8]) -> Option<Vec<(u64, u64)>> {
    if !restore(first) {
        return None;
    }
    let mut pos = number(first, 20, 2)? as usize;
    let end = number(first, 24, 4)? as usize;
    let record = first.get(..end)?;
    while pos + 16 <= end {
        let kind = number(record, pos, 4)?;
        let size = number(record, pos + 4, 4)? as usize;
        if size < 24 || size > end - pos {
            return None;
        }
        let a = &record[pos..pos + size];
        pos += size;
        if kind != 128 || a[9] != 0 {
            continue;
        }
        if a[8] != 1 || number(a, 16, 8)? != 0 || number(a, 12, 2)? != 0 {
            return None;
        }
        let mut p = number(a, 32, 2)? as usize;
        if p < 64 {
            return None;
        }
        let mut location = 0i64;
        let mut list = Vec::new();
        loop {
            let f = *a.get(p)? as usize;
            p += 1;
            if f == 0 {
                return Some(list);
            }
            let (n, d) = (f & 15, f >> 4);
            if !(1..=8).contains(&n) || !(1..=8).contains(&d) {
                return None;
            }
            let count = number(a, p, n)?;
            p += n;
            let shift = 64 - 8 * d;
            let delta = ((number(a, p, d)? << shift) as i64) >> shift;
            p += d;
            location = location.checked_add(delta)?;
            if location <= 0 || count == 0 {
                return None;
            }
            list.push((location as u64, count));
        }
    }
    None
}
pub(crate) fn is_volume_root(root: &Path) -> bool {
    matches!(root.as_os_str().as_encoded_bytes(), [drive, b':', b'\\' | b'/'] if drive.is_ascii_alphabetic())
}
fn volume_info(file: &File) -> Option<[u8; 96]> {
    let mut info = [0u8; 96];
    let mut returned = 0;
    // FSCTL_GET_NTFS_VOLUME_DATA, synchronous handle with a fixed output buffer.
    if unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            0x90064,
            std::ptr::null(),
            0,
            info.as_mut_ptr(),
            96,
            &mut returned,
            std::ptr::null_mut(),
        )
    } == 0
        || returned < 96
    {
        return None;
    }
    Some(info)
}
pub fn load(root: &Path, stop: &AtomicBool) -> Option<Index> {
    let (file, info) = open(root, stop)?;
    build(file, info, stop)
}

// Volume serial, sector and cluster counts, geometry, MFT size and start.
// Free and reserved cluster counters change during normal activity.
pub(crate) fn fingerprint(info: &[u8; 96]) -> [u8; 56] {
    let mut key = [0; 56];
    key[..24].copy_from_slice(&info[..24]);
    key[24..].copy_from_slice(&info[40..72]);
    key
}

#[test]
fn cache_key_detects_different_volumes_and_mft_layouts() {
    let initial = [0; 96];
    for byte in 0..96 {
        let mut other = initial;
        other[byte] = 1;
        assert_eq!(
            fingerprint(&initial) == fingerprint(&other),
            (24..40).contains(&byte) || byte >= 72
        );
    }
}

pub(crate) fn open(root: &Path, stop: &AtomicBool) -> Option<(File, [u8; 96])> {
    if !is_volume_root(root) || stop.load(Ordering::Relaxed) {
        return None;
    }
    let path = root.to_str()?.as_bytes();
    let device = format!("\\\\.\\{}:", path[0] as char);
    let file = File::open(device).ok()?;
    let info = volume_info(&file)?;
    Some((file, info))
}

pub(crate) fn build(mut file: File, info: [u8; 96], stop: &AtomicBool) -> Option<Index> {
    let clusters = number(&info, 16, 8)?;
    let cluster = number(&info, 44, 4)?;
    let width = number(&info, 48, 4)?;
    let valid = number(&info, 56, 8)?;
    let start = number(&info, 64, 8)?;
    if !(512..=65536).contains(&cluster)
        || !(512..=cluster).contains(&width)
        || cluster % width != 0
        || valid % width != 0
        || start >= clusters
        || !cluster.is_power_of_two()
        || !width.is_power_of_two()
    {
        return None;
    }
    let slots = usize::try_from(valid / width).ok()?;
    let mut buf = vec![0u8; cluster as usize];
    file.seek(SeekFrom::Start(start.checked_mul(cluster)?))
        .ok()?;
    file.read_exact(&mut buf[..cluster as usize]).ok()?;
    let parts = runs(&mut buf[..width as usize])?;
    if parts.first()?.0 != start {
        return None;
    }
    let mut index = Index::new(slots)?;
    index.serial = number(&info, 0, 4)? as u32;
    let mut jobs = Vec::new();
    let mut remaining = valid;
    for (lcn, len) in parts {
        if lcn.checked_add(len)? > clusters {
            return None;
        }
        let bytes = len.checked_mul(cluster)?;
        let used = remaining.min(bytes);
        jobs.push((
            lcn.checked_mul(cluster)?,
            used.div_ceil(cluster) * cluster,
            used,
        ));
        remaining -= used;
        if remaining == 0 {
            break;
        }
    }
    if remaining != 0 {
        return None;
    }
    pipeline(file, jobs, width as usize, stop, &mut index)?;
    if stop.load(Ordering::Relaxed) {
        return None;
    }
    index.finish()?;
    Some(index)
}

const BLOCK: usize = 1024 * 1024;

fn pipeline<R: Read + Seek + Send>(
    mut file: R,
    jobs: Vec<(u64, u64, u64)>,
    width: usize,
    stop: &AtomicBool,
    index: &mut Index,
) -> Option<()> {
    use std::sync::mpsc::sync_channel;
    if width == 0 || !BLOCK.is_multiple_of(width) {
        return None;
    }
    std::thread::scope(|scope| {
        // A single sequential reader avoids competing for the volume with
        // live directory enumeration. Decode the previous buffer concurrently.
        let (send, recv) = sync_channel(2);
        let (back, pool) = sync_channel(3);
        for _ in 0..3 {
            back.send(vec![0u8; BLOCK]).ok()?;
        }
        let producer = scope.spawn(move || {
            for (offset, mut bytes, mut used) in jobs {
                if used == 0 || used > bytes || !used.is_multiple_of(width as u64) {
                    return None;
                }
                file.seek(SeekFrom::Start(offset)).ok()?;
                while bytes > 0 {
                    let mut block = pool.recv().ok()?;
                    if stop.load(Ordering::Relaxed) {
                        return None;
                    }
                    let read = bytes.min(BLOCK as u64);
                    file.read_exact(&mut block[..read as usize]).ok()?;
                    let take = used.min(read);
                    send.send((block, take as usize)).ok()?;
                    used -= take;
                    bytes -= read;
                }
            }
            Some(())
        });
        for (mut block, take) in recv {
            if stop.load(Ordering::Relaxed) {
                return None;
            }
            for record in block[..take].chunks_exact_mut(width) {
                index.feed(record)?;
            }
            let _ = back.send(block);
        }
        producer.join().ok()?
    })
}

#[test]
fn pipeline_stops_on_short_read_bad_record_or_cancel() {
    for case in 0..3 {
        let mut idx = Index::new(20).unwrap();
        let mut disk = vec![0u8; 2048];
        if case == 1 {
            disk[..4].copy_from_slice(b"FILE");
            disk[22] = 1; // missing fixup array
        }
        if case == 0 {
            disk.truncate(512);
        }
        assert!(pipeline(
            std::io::Cursor::new(disk),
            vec![(0, 1024, 1024); 20],
            1024,
            &AtomicBool::new(case == 2),
            &mut idx
        )
        .is_none());
    }
}

#[test]
fn pipeline_orders_fragments_and_ignores_cluster_padding() {
    use std::io::Cursor;
    for count in [1, 3, 4, 5, 17] {
        let mut idx = Index::new(17).unwrap();
        let mut disk = vec![0u8; count * 2048];
        let mut jobs = vec![];
        for i in 0..count {
            let offset = (count - 1 - i) * 2048;
            // A wrong feed order fails the slot check in Graph::record.
            let record = &mut disk[offset..offset + 1024];
            record[..4].copy_from_slice(b"FILE");
            record[4] = 48;
            record[6] = 3;
            record[16] = 1;
            record[18] = 1;
            record[20] = 56;
            record[22] = if i == 5 { 3 } else { 1 };
            record[24] = 124;
            record[44] = i as u8;
            record[48] = 8;
            record[510] = 8;
            record[1022] = 8;
            record[56] = 16;
            record[60] = 64;
            record[72] = 36;
            record[76] = 24;
            record[120..124].fill(255);
            disk[offset + 1024..offset + 1028].copy_from_slice(b"FILE");
            disk[offset + 1024 + 22] = 1;
            jobs.push((offset as u64, 2048, 1024));
        }
        let files = Cursor::new(&disk);
        assert!(pipeline(files, jobs, 1024, &AtomicBool::new(false), &mut idx).is_some());
        if count == 17 {
            idx.finish().unwrap();
        }
    }
}
#[test]
fn accepts_only_drive_roots() {
    for name in [r"C:\", "d:/"] {
        assert!(is_volume_root(Path::new(name)));
    }
    for name in [r"C:", r"C:\test", "C:x", r"\\host\share\", r"1:\"] {
        assert!(!is_volume_root(Path::new(name)));
    }
}

#[test]
fn bounds() {
    assert_eq!(number(&[1, 2], 0, 2), Some(513));
    assert_eq!(number(&[0], 1, 8), None);
    assert!(Index::new(2_000_001).is_none());
}
