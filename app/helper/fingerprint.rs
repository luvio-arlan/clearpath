// Shared by app/helper/build.rs and app/src-tauri/build.rs via include!: both sides must derive the
// same fingerprint, so the app only asks for an admin password when the helper actually changed.

fn core_sha256(binaries: &std::path::Path) -> String {
    let target = std::env::var("TARGET").unwrap_or_default();
    let ext = if target.contains("windows") { ".exe" } else { "" };
    let core = binaries.join(format!("mihomo-{target}{ext}"));
    println!("cargo:rerun-if-changed={}", core.display());
    println!("cargo:rerun-if-env-changed=CLEARPATH_CORE_SHA256");
    std::env::var("CLEARPATH_CORE_SHA256")
        .ok()
        .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()))
        .map(|s| s.to_ascii_lowercase())
        .or_else(|| std::fs::read(&core).ok().map(|bytes| hex::encode(sha2::Sha256::digest(bytes))))
        .unwrap_or_default()
}

fn collect_sources(dir: &std::path::Path, root: &std::path::Path, out: &mut Vec<(String, Vec<u8>)>) {
    println!("cargo:rerun-if-changed={}", dir.display());
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_sources(&path, root, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            println!("cargo:rerun-if-changed={}", path.display());
            let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            let text = std::fs::read(&path).unwrap_or_default();
            let normalized: Vec<u8> = text.into_iter().filter(|&b| b != b'\r').collect();
            out.push((rel, normalized));
        }
    }
}

fn helper_fingerprint(helper_src: &std::path::Path, core_sha: &str) -> String {
    use sha2::Digest;
    if let Some(parent) = helper_src.parent() {
        println!("cargo:rerun-if-changed={}", parent.join("Cargo.toml").display());
    }
    let mut files = Vec::new();
    collect_sources(helper_src, helper_src, &mut files);
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let mut h = sha2::Sha256::new();
    for (rel, body) in &files {
        h.update(rel.as_bytes());
        h.update([0]);
        h.update(body);
        h.update([0]);
    }
    h.update(core_sha.as_bytes());
    hex::encode(h.finalize())[..16].to_string()
}
