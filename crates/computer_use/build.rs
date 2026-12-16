fn main() {
    #[cfg(target_os = "macos")]
    {
        use std::env;
        use std::path::PathBuf;
        use std::process::Command;

        println!("cargo:rerun-if-changed=src/macos_screen_capture.m");
        let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
        let obj_path = out_dir.join("macos_screen_capture.o");
        let lib_path = out_dir.join("liborrery_screen_capture.a");

        let status = Command::new("/usr/bin/clang")
            .args([
                "-fobjc-arc",
                "-O2",
                "-c",
                "src/macos_screen_capture.m",
                "-o",
            ])
            .arg(&obj_path)
            .status()
            .expect("failed to run /usr/bin/clang for macos_screen_capture.m");
        assert!(status.success(), "clang failed to compile src/macos_screen_capture.m");

        let ar_status = Command::new("/usr/bin/ar")
            .arg("rcs")
            .arg(&lib_path)
            .arg(&obj_path)
            .status()
            .expect("failed to run /usr/bin/ar for liborrery_screen_capture.a");
        assert!(ar_status.success(), "ar failed to archive liborrery_screen_capture.a");

        println!("cargo:rustc-link-search=native={}", out_dir.display());
        println!("cargo:rustc-link-lib=static=orrery_screen_capture");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=ApplicationServices");
        println!("cargo:rustc-link-lib=framework=ScreenCaptureKit");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        println!("cargo:rustc-link-lib=framework=ImageIO");
        println!("cargo:rustc-link-lib=framework=UniformTypeIdentifiers");
        println!("cargo:rustc-link-lib=framework=Security");
    }
}
