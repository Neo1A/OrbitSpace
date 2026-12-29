//! Compare release builds on a stable local tree. No file contents are read.
use orbit_engine::{scan, Report, Row};
use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    path::PathBuf,
    sync::atomic::AtomicBool,
    time::Instant,
};

// Check every displayed row, including its parent, order and hard-link ownership.
// Deliberately outside the timed section; the digest is for same-toolchain comparisons.
fn digest(report: &Report) -> u64 {
    let mut hash = DefaultHasher::new();
    let mut stack = vec![0];
    let mut count = 0;
    while let Some(id) = stack.pop() {
        let mut offset = 0;
        loop {
            let page = report.page(id, offset, "").expect("missing directory");
            if id == 0 && offset == 0 {
                assert_eq!(page.here.files, report.stats.files);
                assert_eq!(page.here.logical, report.stats.logical);
                assert_eq!(page.here.allocated, report.stats.allocated);
            }
            offset += page.items.len();
            for Row {
                id,
                name,
                folder,
                logical,
                allocated,
                files,
                parent,
                flags,
                ..
            } in page.items
            {
                (id, name, folder, logical, allocated, files, parent, flags).hash(&mut hash);
                if folder {
                    stack.push(id);
                }
                count += 1;
            }
            if offset >= page.total {
                break;
            }
        }
    }
    assert_eq!(count, report.stats.files + report.stats.folders);
    hash.finish()
}

#[cfg(windows)]
fn peak_bytes() -> std::io::Result<usize> {
    #[repr(C)]
    #[derive(Default)]
    struct Counters {
        size: u32,
        faults: u32,
        peak: usize,
        other: [usize; 7],
    }
    #[link(name = "psapi")]
    extern "system" {
        fn GetProcessMemoryInfo(handle: isize, counters: *mut Counters, size: u32) -> i32;
    }
    let size = std::mem::size_of::<Counters>() as u32;
    let mut c = Counters {
        size,
        ..Default::default()
    };
    // -1 is the Windows pseudo-handle for the current process.
    if unsafe { GetProcessMemoryInfo(-1, &mut c, size) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(c.peak)
}

fn main() -> Result<(), String> {
    let mut args = std::env::args_os().skip(1);
    let root = PathBuf::from(
        args.next()
            .ok_or("usage: scan_bench PATH [runs] [--fast]")?,
    );
    let root = std::path::absolute(root).map_err(|e| e.to_string())?;
    let runs = args
        .next()
        .map_or(Ok(5), |v| v.to_string_lossy().parse::<usize>())
        .map_err(|_| "invalid run count")?;
    if !(1..=101).contains(&runs) {
        return Err("runs must be 1..=101".into());
    }
    let fast = match args.next() {
        None => false,
        Some(flag) if flag == "--fast" && args.next().is_none() => true,
        _ => return Err("usage: scan_bench PATH [runs] [--fast]".into()),
    };
    let stop = AtomicBool::new(false);
    let warm = scan(root.clone(), fast, &stop, |_| {})?;
    let expected = digest(&warm);
    let s = &warm.stats;
    println!(
        "mode={} files={} folders={} logical={} allocated={} aliases={} skipped={} errors={} \
         estimated={} batched={} indexed={} verified={} digest={expected:016x}",
        s.mode,
        s.files,
        s.folders,
        s.logical,
        s.allocated,
        s.aliases,
        s.skipped,
        s.errors,
        s.estimated,
        s.batched,
        s.indexed_dirs,
        s.verified
    );
    let start = Instant::now();
    let sorted = warm.query(0, 0, "", "all", "name", true).unwrap();
    let first = start.elapsed();
    let start = Instant::now();
    let pages = sorted.total.div_ceil(100).min(100);
    for i in 0..pages {
        let page = warm.query(0, i * 100, "", "all", "name", true).unwrap();
        assert_eq!(page.total, sorted.total);
        std::hint::black_box(page);
    }
    println!(
        "sort_ms={:.3} pages={} cached_mean_ms={:.4}",
        first.as_secs_f64() * 1000.,
        pages,
        start.elapsed().as_secs_f64() * 1000. / pages.max(1) as f64
    );
    drop(warm);
    let mut ms = Vec::new();
    for _ in 0..runs {
        let start = Instant::now();
        let report = scan(root.clone(), fast, &stop, |_| {})?;
        let elapsed = start.elapsed().as_secs_f64() * 1000.;
        if digest(&report) != expected {
            return Err("tree changed between scans".into());
        }
        ms.push(elapsed);
    }
    #[cfg(windows)]
    println!(
        "peak_working_set_bytes={}",
        peak_bytes().map_err(|e| e.to_string())?
    );
    println!("ms={ms:.2?}");
    ms.sort_by(f64::total_cmp);
    println!("median_ms={:.2}", (ms[(runs - 1) / 2] + ms[runs / 2]) / 2.);
    Ok(())
}
