//! Shared admission check for normal scans, the privileged worker and cloud previews.
use std::path::Path;

#[cfg(windows)]
pub(crate) fn check(path: &str) -> Result<(), String> {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    let bytes = path.as_bytes();
    if bytes.len() < 3
        || !bytes[0].is_ascii_alphabetic()
        || &bytes[1..3] != b":\\"
        || path[3..].contains([':', '/', '\0'])
        || path[3..].split('\\').any(|s| s.ends_with(['.', ' ']))
    {
        return Err("仅支持本地盘符绝对路径，不支持网络、设备或相对路径".into());
    }
    let root = [bytes[0] as u16, 58, 92, 0];
    if !matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 5 | 6) {
        return Err("目标不是可用的本地磁盘".into());
    }
    let mut current = std::path::PathBuf::new();
    // Inspect from the root down, before following an intermediate junction.
    for part in Path::new(path).components() {
        current.push(part);
        if !current.is_absolute() {
            continue;
        }
        let metadata = current.symlink_metadata().map_err(|e| e.to_string())?;
        if !metadata.is_dir() || metadata.file_attributes() & 0x400 != 0 {
            return Err("目标及其上级必须为真实目录，不能经过链接或联接点".into());
        }
    }
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn check(path: &str) -> Result<(), String> {
    if Path::new(path).is_absolute() && Path::new(path).is_dir() {
        Ok(())
    } else {
        Err("请选择本地目录".into())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn rejects_ambiguous_or_remote_paths() {
        for p in [
            "",
            r"C:temp",
            r"\\server\share",
            r"\\?\C:\",
            r"\\.\C:",
            r"C:\temp\..",
            r"C:\.\test",
            r"C:\test:stream",
            "C:\\\0",
            "C:/Windows",
            r"C:\temp.",
        ] {
            assert!(check(p).is_err(), "{p:?}");
        }
        assert!(check(env!("CARGO_MANIFEST_DIR")).is_ok());
        assert!(check(concat!(env!("CARGO_MANIFEST_DIR"), r"\Cargo.toml")).is_err());
    }
}
