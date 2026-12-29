use std::{
    ffi::c_void,
    fs::OpenOptions,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
};
#[link(name = "kernel32")]
extern "system" {
    fn GetFileInformationByHandle(h: *mut c_void, info: *mut u32) -> i32;
    fn GetFileInformationByHandleEx(h: *mut c_void, class: u32, data: *mut u8, size: u32) -> i32;
    fn GetDiskFreeSpaceExW(
        path: *const u16,
        available: *mut u64,
        total: *mut u64,
        free: *mut u64,
    ) -> i32;
    fn GetDriveTypeW(path: *const u16) -> u32;
}
pub fn disks() -> Vec<super::Disk> {
    let mut out = vec![];
    for letter in b'A'..=b'Z' {
        let path = format!("{}:\\", letter as char);
        let wide: Vec<_> = path.encode_utf16().chain([0]).collect();
        let (mut free, mut total) = (0, 0);
        unsafe {
            if matches!(GetDriveTypeW(wide.as_ptr()), 2 | 3)
                && GetDiskFreeSpaceExW(wide.as_ptr(), std::ptr::null_mut(), &mut total, &mut free)
                    != 0
            {
                out.push(super::Disk { path, total, free })
            }
        }
    }
    out
}
#[repr(C)]
#[derive(Default)]
struct Standard {
    allocation: i64,
    end: i64,
    links: u32,
    pending: u8,
    dir: u8,
    padding: [u8; 2],
}
pub fn measure(path: &Path, len: u64) -> Option<(u32, u64, u64)> {
    let f = OpenOptions::new()
        .access_mode(128)
        .share_mode(7)
        .custom_flags(0x00200000)
        .open(path)
        .ok()?;
    let h = f.as_raw_handle();
    // BY_HANDLE_FILE_INFORMATION contains 13 DWORDs. Keep the handle alive for both queries.
    let mut info = [0u32; 13];
    if unsafe { GetFileInformationByHandle(h, info.as_mut_ptr()) } == 0 || info[0] & 0x410 != 0 {
        return None;
    }
    let id = (info[11] as u64) << 32 | info[12] as u64;
    if id == 0 || ((info[8] as u64) << 32 | info[9] as u64) != len {
        return None;
    }
    let mut data = Standard::default();
    if unsafe {
        GetFileInformationByHandleEx(
            h,
            1,
            (&mut data as *mut Standard).cast(),
            std::mem::size_of::<Standard>() as u32,
        )
    } == 0
        || data.pending != 0
        || data.dir != 0
        || data.end as u64 != len
    {
        return None;
    }
    let bytes = u64::try_from(data.allocation).ok()?;
    Some((info[7], id, bytes))
}

// FILE_ID_BOTH_DIR_INFO contains length, allocation and file reference in the
// same directory query. Discard the entire page set on any malformed entry.
pub(super) fn listing(
    journal: Option<&super::usn::Journal>,
    dir: &Path,
    stop: &std::sync::atomic::AtomicBool,
    page: &mut [u64],
    limit: usize,
) -> Option<Vec<super::Entry>> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    let f = OpenOptions::new()
        .access_mode(1 | 128)
        .share_mode(7)
        .custom_flags(0x02200000)
        .open(dir)
        .ok()?;
    let h = f.as_raw_handle();
    let mut info = [0u32; 13];
    if unsafe { GetFileInformationByHandle(h, info.as_mut_ptr()) } == 0 || info[0] & 0x410 != 16 {
        return None;
    }
    let id = (info[11] as u64) << 32 | info[12] as u64;
    let stamp = (info[6] as u64) << 32 | info[5] as u64;
    if let Some(rows) = journal.and_then(|j| j.get(dir, id, info[7], stamp, limit)) {
        return Some(rows);
    }
    let mut entries = Vec::new();
    let page_size = u32::try_from(std::mem::size_of_val(page)).ok()?;
    loop {
        if stop.load(std::sync::atomic::Ordering::Relaxed) {
            return None;
        }
        if unsafe { GetFileInformationByHandleEx(h, 10, page.as_mut_ptr().cast(), page_size) } == 0
        {
            if std::io::Error::last_os_error().raw_os_error() != Some(18) {
                return None;
            }
            if let Some(j) = journal {
                j.put(dir, id, info[7], stamp, &entries);
            }
            return Some(entries);
        }
        // The backing storage is initialized and aligned for a Windows directory page.
        let mut b =
            unsafe { std::slice::from_raw_parts(page.as_ptr().cast::<u8>(), page_size as usize) };
        loop {
            let d = |i: usize| Some(u32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?));
            let q = |i: usize| Some(u64::from_le_bytes(b.get(i..i + 8)?.try_into().ok()?));
            let next = d(0)? as usize;
            let len = d(60)? as usize;
            if len == 0
                || !len.is_multiple_of(2)
                || len > b.len().checked_sub(104)?
                || (next != 0 && (next < 104 + len || !next.is_multiple_of(8)))
            {
                return None;
            }
            // Windows is little-endian. A u64-aligned page, 8-byte record
            // offsets and the 104-byte header guarantee UTF-16 alignment.
            let raw = b.get(104..104 + len)?;
            // SAFETY: all u16 bit patterns are valid. The page remains borrowed
            // until OsString has copied the name and the next query starts.
            let (prefix, words, suffix) = unsafe { raw.align_to::<u16>() };
            if !prefix.is_empty()
                || !suffix.is_empty()
                || words.iter().any(|c| matches!(c, 0 | 47 | 58 | 92))
            {
                return None;
            }
            if !matches!(words, [46] | [46, 46]) {
                if entries.len() >= limit {
                    return None;
                }
                let name = OsString::from_wide(words);
                let attrs = d(56)?;
                let key = q(96)?;
                let size = q(48)?;
                let len = q(40)?;
                let cached = (attrs & 0x5e10 == 0 && key != 0 && size <= i64::MAX as u64)
                    .then_some((info[7], key, size));
                entries.push(super::Entry {
                    modified: (q(24)? / 10_000_000).saturating_sub(11_644_473_600),
                    name,
                    attrs,
                    len,
                    cached,
                });
            }
            if next == 0 {
                break;
            }
            b = b.get(next..)?;
        }
    }
}
