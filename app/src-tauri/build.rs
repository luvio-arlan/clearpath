use sha2::Digest;

include!("../helper/fingerprint.rs");

fn main() {
    let digest = core_sha256(std::path::Path::new("binaries"));
    let build = helper_fingerprint(std::path::Path::new("../helper/src"), &digest);
    println!("cargo:rustc-env=CLEARPATH_HELPER_BUILD={build}");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let source = "src/platform/traffic.m";
        println!("cargo:rerun-if-changed={source}");
        cc::Build::new().file(source).flag("-fobjc-arc").compile("traffic");
        println!("cargo:rustc-link-lib=framework=QuartzCore");
        println!("cargo:rustc-link-lib=framework=AppKit");
    }
    tauri_build::build()
}
