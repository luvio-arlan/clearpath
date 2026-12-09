//! Bakes the SHA-256 of the bundled mihomo (`src-tauri/binaries/mihomo-<target>`) into the helper;
//! the helper refuses to install or start any other kernel binary.
use sha2::{Digest, Sha256};
use std::path::PathBuf;

fn main() {
    let target = std::env::var("TARGET").unwrap_or_default();
    let ext = if target.contains("windows") { ".exe" } else { "" };
    let core = PathBuf::from("../src-tauri/binaries").join(format!("mihomo-{target}{ext}"));
    println!("cargo:rerun-if-changed={}", core.display());
    println!("cargo:rerun-if-env-changed=CLEARPATH_CORE_SHA256");
    let digest = std::env::var("CLEARPATH_CORE_SHA256")
        .ok()
        .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()))
        .or_else(|| std::fs::read(&core).ok().map(|bytes| hex::encode(Sha256::digest(bytes))))
        .unwrap_or_default();
    println!("cargo:rustc-env=CLEARPATH_CORE_SHA256={digest}");
}
