fn main() {
    tauri_build::build();
    // Direct GNU ld.lld cannot consume the raw .res member in libresource.a.
    // Link a COFF resource object so Common Controls v6 is activated at startup.
    if std::env::var("TARGET").unwrap() == "x86_64-pc-windows-gnu"
        && std::env::var("CARGO_ENCODED_RUSTFLAGS")
            .unwrap_or_default()
            .contains("linker-flavor=ld.lld")
    {
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let obj = out.join("orbit-res.obj");
        let status = std::process::Command::new("llvm-cvtres.exe")
            .arg("/machine:x64")
            .arg(format!("/out:{}", obj.display()))
            .arg(out.join("libresource.a.res"))
            .status()
            .expect("LLVM resource converter required for GNU ld.lld");
        assert!(status.success());
        println!("cargo:rustc-link-arg-bin=orbitspace={}", obj.display());
    }
}
