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
pub fn measure(
    path: &Path,
    len: u64,
    index: Option<&super::ntfs::Index>,
) -> Option<(u32, u64, u64, bool)> {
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
    let verified = index.and_then(|i| i.lookup(id, len)) == Some(bytes);
    Some((info[7], id, bytes, verified))
}

// FILE_ID_BOTH_DIR_INFO contains length, allocation and file reference in the
// same directory query. Discard the entire page set on any malformed entry.
pub(super) fn listing(
    index: Option<&super::ntfs::Index>,
    used: &mut bool,
    dir: &Path,
    stop: &std::sync::atomic::AtomicBool,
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
    // Use only directories the caller can open, matching the live reference and sequence.
    let reference = (info[11] as u64) << 32 | info[12] as u64;
    if let Some(i) = index {
        if reference & 0x0000_ffff_ffff_ffff != 5 && i.serial == info[7] {
            if let Some(rows) = i.directory(reference, info[7], stop) {
                *used = true;
                return Some(rows);
            }
        }
    }
    let mut entries = Vec::new();
    let mut page = vec![0u64; 8192];
    loop {
        if stop.load(std::sync::atomic::Ordering::Relaxed) {
            return None;
        }
        if unsafe { GetFileInformationByHandleEx(h, 10, page.as_mut_ptr().cast(), 65536) } == 0 {
            return (std::io::Error::last_os_error().raw_os_error() == Some(18)).then_some(entries);
        }
        // The backing storage is initialized and aligned for a Windows directory page.
        let mut b = unsafe { std::slice::from_raw_parts(page.as_ptr().cast::<u8>(), 65536) };
        loop {
            let d = |i: usize| Some(u32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?));
            let q = |i: usize| Some(u64::from_le_bytes(b.get(i..i + 8)?.try_into().ok()?));
            let next = d(0)? as usize;
            let len = d(60)? as usize;
            if len == 0
                || len % 2 != 0
                || len > 65536 - 104
                || (next != 0 && (next < 104 + len || next % 8 != 0))
            {
                return None;
            }
            let words: Vec<_> = b
                .get(104..104 + len)?
                .chunks_exact(2)
                .map(|s| u16::from_le_bytes([s[0], s[1]]))
                .collect();
            if words.iter().any(|c| matches!(c, 0 | 47 | 58 | 92)) {
                return None;
            }
            let name = OsString::from_wide(&words);
            if name != "." && name != ".." {
                let attrs = d(56)?;
                let key = q(96)?;
                let size = q(48)?;
                let len = q(40)?;
                let cached = (attrs & 0x5e10 == 0 && key != 0 && size <= i64::MAX as u64)
                    .then_some((info[7], key, size, false));
                entries.push(super::Entry {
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
