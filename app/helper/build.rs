use sha2::Digest;

include!("fingerprint.rs");

fn main() {
    let digest = core_sha256(std::path::Path::new("../src-tauri/binaries"));
    let build = helper_fingerprint(std::path::Path::new("src"), &digest);
    println!("cargo:rustc-env=CLEARPATH_CORE_SHA256={digest}");
    println!("cargo:rustc-env=CLEARPATH_HELPER_BUILD={build}");
}
