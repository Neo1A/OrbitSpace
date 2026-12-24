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
    println!("ms={ms:.2?}");
    ms.sort_by(f64::total_cmp);
    println!("median_ms={:.2}", (ms[(runs - 1) / 2] + ms[runs / 2]) / 2.);
    Ok(())
}
