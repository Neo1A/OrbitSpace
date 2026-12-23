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
    fn DeviceIoControl(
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
pub fn load(root: &Path, stop: &AtomicBool) -> Option<Index> {
    let path = root.to_str()?.as_bytes();
    if path.len() != 3 || !path[0].is_ascii_alphabetic() || path[1] != b':' {
        return None;
    }
    let mut file = File::open(format!("\\\\.\\{}:", path[0] as char)).ok()?;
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
    let mut buf = vec![0u8; 1024 * 1024];
    file.seek(SeekFrom::Start(start.checked_mul(cluster)?))
        .ok()?;
    file.read_exact(&mut buf[..cluster as usize]).ok()?;
    let parts = runs(&mut buf[..width as usize])?;
    if parts.first()?.0 != start {
        return None;
    }
    let mut index = Index::new(slots)?;
    index.serial = number(&info, 0, 4)? as u32;
    // One sequential producer overlaps reads with decoding, with three
    // reusable buffers limiting memory and backpressure on a slow decoder.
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
    pipeline(&mut file, jobs, width as usize, stop, &mut index)?;
    index.finish()?;
    Some(index)
}
fn pipeline<R: Read + Seek + Send>(
    file: &mut R,
    jobs: Vec<(u64, u64, u64)>,
    width: usize,
    stop: &AtomicBool,
    index: &mut Index,
) -> Option<()> {
    use std::sync::mpsc::sync_channel;
    std::thread::scope(|scope| {
        let (send, recv) = sync_channel(2);
        let (back, pool) = sync_channel(3);
        for _ in 0..3 {
            back.send(vec![0u8; 1024 * 1024]).ok()?
        }
        let producer = scope.spawn(move || {
            for (offset, mut bytes, mut used) in jobs {
                file.seek(SeekFrom::Start(offset)).ok()?;
                while bytes > 0 {
                    if stop.load(Ordering::Relaxed) {
                        return None;
                    }
                    let mut block = pool.recv().ok()?;
                    let read = bytes.min(block.len() as u64);
                    file.read_exact(&mut block[..read as usize]).ok()?;
                    let take = used.min(read);
                    send.send((block, take as usize)).ok()?;
                    used -= take;
                    bytes -= read;
                }
            }
            Some(())
        });
        for (mut block, len) in recv {
            if stop.load(Ordering::Relaxed) {
                return None;
            }
            for record in block[..len].chunks_exact_mut(width) {
                index.feed(record)?
            }
            let _ = back.send(block);
        }
        producer.join().ok()?
    })
}
#[test]
fn pipeline_rejects_truncation_and_cancels() {
    let mut idx = Index::new(20).unwrap();
    for stop in [false, true] {
        let mut f = std::io::Cursor::new(vec![0u8; 512]);
        assert!(pipeline(
            &mut f,
            vec![(0, 1024, 1024)],
            512,
            &AtomicBool::new(stop),
            &mut idx
        )
        .is_none());
    }
}

#[test]
fn bounds() {
    assert_eq!(number(&[1, 2], 0, 2), Some(513));
    assert_eq!(number(&[0], 1, 8), None);
    assert!(Index::new(2_000_001).is_none());
}
