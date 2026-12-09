//! clearpath-helper: privileged service that runs the bundled mihomo for TUN mode.
//! Accepts only the allowlisted commands in `protocol.rs`; never executes caller-supplied paths.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod kernel;
mod netrestore;
mod paths;
mod protocol;
mod sanitize;
mod server;
mod service;
mod sys;

use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("run") => service::run(),
        Some("install") => service::parse_install_args(&args[1..]).and_then(|a| service::install(&a)),
        Some("uninstall") => service::uninstall(),
        Some("version") => serde_json::to_string(&server::version_info())
            .map(|v| println!("{v}"))
            .map_err(|e| e.to_string()),
        _ => Err("usage: clearpath-helper <run|install|uninstall|version>".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("clearpath-helper: {e}");
            ExitCode::FAILURE
        }
    }
}
