fn main() {
    #[cfg(target_os = "macos")]
    compile_macos_voice_bridge();

    tauri_build::build()
}

#[cfg(target_os = "macos")]
fn compile_macos_voice_bridge() {
    use std::path::PathBuf;
    use std::process::Command;

    println!("cargo:rerun-if-changed=src/macos_voice_bridge.m");

    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR missing"));
    let obj_path = out_dir.join("macos_voice_bridge.o");
    let lib_path = out_dir.join("libmacos_voice_bridge.a");

    let status = Command::new("/usr/bin/clang")
        .args([
            "-c",
            "-fobjc-arc",
            "-O2",
            "-Wall",
            "src/macos_voice_bridge.m",
            "-o",
        ])
        .arg(&obj_path)
        .status()
        .expect("failed to invoke clang for macos_voice_bridge.m");
    assert!(
        status.success(),
        "clang failed compiling src/macos_voice_bridge.m"
    );

    let ar_status = Command::new("/usr/bin/ar")
        .args(["crus"])
        .arg(&lib_path)
        .arg(&obj_path)
        .status()
        .expect("failed to invoke ar for libmacos_voice_bridge.a");
    assert!(
        ar_status.success(),
        "ar failed creating libmacos_voice_bridge.a"
    );

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=macos_voice_bridge");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-lib=framework=AVFoundation");
    println!("cargo:rustc-link-lib=framework=Speech");
}
