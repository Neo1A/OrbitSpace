//! Offline classification. No filesystem lookups for project markers and no network calls.
use orbit_engine::Report;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Roots {
    windows: Option<PathBuf>,
    local: Option<PathBuf>,
    documents: Option<PathBuf>,
}
impl Roots {
    pub fn permits_feature(&self, path: &Path, system: bool) -> bool {
        match classify(path, self, Markers::default()) {
            Rule::Documents => false,
            Rule::Windows | Rule::WinSxs => system,
            _ => !system,
        }
    }
    #[cfg(windows)]
    pub fn current() -> Self {
        use windows_sys::Win32::UI::Shell::{
            SHGetFolderPathW, CSIDL_FLAG_DONT_VERIFY, CSIDL_LOCAL_APPDATA, CSIDL_PERSONAL,
            CSIDL_WINDOWS,
        };
        fn known(id: u32) -> Option<PathBuf> {
            let mut buf = [0u16; 260];
            // The Shell writes at most MAX_PATH code units, including the terminator.
            let hr = unsafe {
                SHGetFolderPathW(
                    std::ptr::null_mut(),
                    (id | CSIDL_FLAG_DONT_VERIFY) as i32,
                    std::ptr::null_mut(),
                    0,
                    buf.as_mut_ptr(),
                )
            };
            if hr != 0 {
                return None;
            }
            let path =
                PathBuf::from(String::from_utf16(&buf[..buf.iter().position(|&x| x == 0)?]).ok()?);
            path.is_absolute().then_some(path)
        }
        Self {
            windows: known(CSIDL_WINDOWS),
            local: known(CSIDL_LOCAL_APPDATA),
            documents: known(CSIDL_PERSONAL),
        }
    }
    #[cfg(not(windows))]
    pub fn current() -> Self {
        Self::default()
    }
}

#[derive(Default, Serialize, Deserialize)]
pub struct Group {
    pub count: u64,
    logical: u64,
    allocated: u64,
}
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Rule {
    Windows,
    WinSxs,
    Documents,
    Chrome,
    Edge,
    Firefox,
    Cargo,
    Npm,
    Unknown,
}
#[derive(Serialize, Deserialize)]
struct Finding {
    id: usize,
    path: String,
    allocated: u64,
    rule: Rule,
}
#[derive(Serialize, Deserialize)]
pub struct Summary {
    pub groups: [Group; 9],
    current: Rule,
    found: usize,
    items: Vec<Finding>,
}

fn category(name: &str) -> usize {
    let Some((base, ext)) = name.rsplit_once('.') else {
        return 8;
    };
    if base.is_empty() || ext.len() > 10 {
        return 8;
    }
    match ext.to_ascii_lowercase().as_str() {
        "mp4" | "mkv" | "avi" | "mov" | "wmv" | "flv" | "webm" | "m4v" | "mpeg" | "mpg" => 0,
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "svg" | "tif" | "tiff" | "heic"
        | "avif" | "raw" | "psd" => 1,
        "pdf" | "txt" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "csv" | "md" | "rtf"
        | "odt" | "epub" => 2,
        "zip" | "7z" | "rar" | "tar" | "gz" | "xz" | "bz2" | "tgz" | "zst" => 3,
        "msi" | "msix" | "msixbundle" | "appx" | "apk" | "deb" | "rpm" | "pkg" => 4,
        "exe"
            if base
                .to_ascii_lowercase()
                .split(|c: char| !c.is_ascii_alphanumeric())
                .any(|token| matches!(token, "setup" | "install" | "installer")) =>
        {
            4
        }
        "iso" | "img" | "vhd" | "vhdx" | "vmdk" | "vdi" | "dmg" => 5,
        "rs" | "js" | "ts" | "jsx" | "tsx" | "vue" | "py" | "java" | "go" | "c" | "cpp" | "h"
        | "hpp" | "cs" | "kt" | "swift" | "html" | "css" | "json" | "toml" | "yaml" | "yml"
        | "sql" => 6,
        "db" | "sqlite" | "sqlite3" | "db3" | "mdb" | "accdb" | "mdf" | "ldf" | "dbf" => 7,
        _ => 8,
    }
}
fn under(path: &Path, root: &Path) -> bool {
    let mut parts = path.components();
    root.components().all(|r| {
        parts
            .next()
            .is_some_and(|p| p.as_os_str().eq_ignore_ascii_case(r.as_os_str()))
    })
}
#[derive(Default, Clone, Copy)]
struct Markers {
    cargo: bool,
    maven: bool,
    npm: bool,
}
fn classify(p: &Path, r: &Roots, m: Markers) -> Rule {
    use Rule::*;
    if let Some(w) = &r.windows {
        if under(p, w) {
            return if under(p, &w.join("WinSxS")) {
                WinSxs
            } else {
                Windows
            };
        }
    }
    if r.documents.as_ref().is_some_and(|d| under(p, d)) {
        return Documents;
    }
    let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
    if name.eq_ignore_ascii_case("target") && m.cargo && !m.maven {
        return Cargo;
    }
    if name.eq_ignore_ascii_case("node_modules") && m.npm {
        return Npm;
    }
    if let Some(local) = &r.local {
        if name.eq_ignore_ascii_case("cache") {
            for (suffix, rule) in [
                (r"Google\Chrome\User Data\Default\Cache", Chrome),
                (r"Microsoft\Edge\User Data\Default\Cache", Edge),
            ] {
                if p.as_os_str()
                    .eq_ignore_ascii_case(local.join(suffix).as_os_str())
                {
                    return rule;
                }
            }
        }
        if name.eq_ignore_ascii_case("cache2")
            && p.parent().and_then(Path::parent).is_some_and(|x| {
                x.as_os_str()
                    .eq_ignore_ascii_case(local.join(r"Mozilla\Firefox\Profiles").as_os_str())
            })
        {
            return Firefox;
        }
    }
    Unknown
}
fn markers(report: &Report, id: usize) -> Markers {
    let mut m = Markers::default();
    if let Some((_, kids)) = report.entry(id) {
        for &i in kids {
            let row = report.entry(i).unwrap().0;
            if !row.folder {
                m.cargo |= row.name.eq_ignore_ascii_case("Cargo.toml");
                m.maven |= row.name.eq_ignore_ascii_case("pom.xml");
                m.npm |= row.name.eq_ignore_ascii_case("package.json");
            }
        }
    }
    m
}

pub fn summarize(report: &Report, id: usize, roots: &Roots) -> Option<Summary> {
    let (root, _) = report.entry(id)?;
    if !root.folder {
        return None;
    }
    let mut path = PathBuf::from(&report.entry(0)?.0.name);
    let mut names = vec![];
    let mut cursor = root;
    while cursor.id != 0 {
        names.push(&cursor.name);
        cursor = report.entry(cursor.parent)?.0;
    }
    path.extend(names.into_iter().rev());
    let current = classify(
        &path,
        roots,
        if id == 0 {
            Markers::default()
        } else {
            markers(report, root.parent)
        },
    );
    let mut out = Summary {
        groups: Default::default(),
        found: 0,
        current,
        items: vec![],
    };
    // Keep only a traversal stack and the largest 100 matches. Never sum nested directories.
    let mut stack = vec![(id, 0, markers(report, id), current)];
    while let Some((dir, pos, m, parent_rule)) = stack.last_mut() {
        let kids = report.entry(*dir)?.1;
        let Some(&child) = kids.get(*pos) else {
            stack.pop();
            path.pop();
            continue;
        };
        *pos += 1;
        let row = report.entry(child)?.0;
        if !row.folder {
            let g = &mut out.groups[category(&row.name)];
            g.count += 1;
            g.logical = g.logical.saturating_add(row.logical);
            g.allocated = g.allocated.saturating_add(row.allocated);
            continue;
        }
        path.push(&row.name);
        let rule = classify(&path, roots, *m);
        if rule != Rule::Unknown
            && (!matches!(rule, Rule::Windows | Rule::WinSxs | Rule::Documents)
                || rule != *parent_rule)
        {
            out.found += 1;
            let rank = out.items.partition_point(|x| x.allocated >= row.allocated);
            if rank < 100 {
                out.items.insert(
                    rank,
                    Finding {
                        id: child,
                        path: path.display().to_string(),
                        allocated: row.allocated,
                        rule,
                    },
                );
                out.items.truncate(100);
            }
        }
        stack.push((child, 0, markers(report, child), rule));
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use Rule::*;
    fn roots() -> Roots {
        Roots {
            windows: Some(r"C:\Windows".into()),
            local: Some(r"C:\Users\me\Local".into()),
            documents: Some(r"D:\My Docs".into()),
        }
    }
    #[test]
    fn file_groups() {
        for (i, name) in [
            "a.MP4", "a.png", "a.docx", "a.tar.gz", "a.msi", "a.vhdx", "a.rs", "a.sqlite", "a",
        ]
        .iter()
        .enumerate()
        {
            assert_eq!(category(name), i)
        }
        assert_eq!(category(".jpg"), 8);
        assert_eq!(category("app.exe"), 8);
        assert_eq!(category("uninstall.exe"), 8);
        assert_eq!(category("app-setup.exe"), 4);
    }
    #[cfg(windows)]
    #[test]
    fn seven_templates() {
        let r = roots();
        assert!(!r.permits_feature(Path::new(r"D:\My Docs\target"), false));
        assert!(!r.permits_feature(Path::new(r"C:\Windows\WinSxS\target"), false));
        assert!(r.permits_feature(Path::new(r"C:\Windows\WinSxS"), true));
        for (app, rule) in [("Google\\Chrome", Chrome), ("Microsoft\\Edge", Edge)] {
            let base = r.local.as_ref().unwrap().join(app).join("User Data");
            assert_eq!(
                classify(&base.join("Default\\Cache"), &r, Markers::default()),
                rule
            );
            for wrong in [
                base.join("Profile 1\\Cache"),
                base.join("Default\\Cache2"),
                PathBuf::from(r"D:\Default\Cache"),
            ] {
                assert_eq!(classify(&wrong, &r, Markers::default()), Unknown)
            }
        }
        let check = |p: &str| classify(Path::new(p), &r, Markers::default());
        assert_eq!(
            check(r"C:\Users\me\Local\Mozilla\Firefox\Profiles\abc.default\cache2"),
            Firefox
        );
        assert_eq!(
            check(r"C:\Users\me\Local\Mozilla\Firefox\Profiles\cache2"),
            Unknown
        );
        assert_eq!(check(r"D:\Profiles\abc.default\cache2"), Unknown);
        assert_eq!(check(r"C:\Windows\WinSxS"), WinSxs);
        assert_eq!(check(r"C:\WINDOWS\winsxs\sub"), WinSxs);
        assert_eq!(check(r"D:\Windows\WinSxS"), Unknown);
        assert_eq!(check(r"C:\Windows\WinSxS-old"), Windows);
        assert_eq!(check(r"D:\My Docs"), Documents);
        assert_eq!(check(r"D:\My Docs\sub"), Documents);
        assert_eq!(check(r"C:\My Docs"), Unknown);
        assert_eq!(check(r"D:\My Docs copy"), Unknown);
        let m = Markers {
            cargo: true,
            npm: true,
            maven: false,
        };
        for (name, rule) in [("target", Cargo), ("node_modules", Npm)] {
            assert_eq!(check(name), Unknown);
            assert_eq!(classify(Path::new(name), &r, m), rule);
            assert_eq!(
                classify(&Path::new(r"C:\Windows\WinSxS").join(name), &r, m),
                WinSxs
            );
            assert_eq!(
                classify(&Path::new(r"D:\My Docs").join(name), &r, m),
                Documents
            );
        }
        assert_eq!(
            classify(Path::new("target"), &r, Markers { maven: true, ..m }),
            Unknown
        );
        assert_eq!(classify(Path::new("node_modules_old"), &r, m), Unknown);
    }
}
