use sha2::Digest;

include!("../helper/fingerprint.rs");

fn main() {
    let digest = core_sha256(std::path::Path::new("binaries"));
    let build = helper_fingerprint(std::path::Path::new("../helper/src"), &digest);
    println!("cargo:rustc-env=CLEARPATH_HELPER_BUILD={build}");
    tauri_build::build()
}
