//! Clearpath engine: drives the privileged helper that runs the bundled mihomo in TUN mode.
//! The wire protocol (and its command allowlist) is shared verbatim with `app/helper`.
#[path = "../../../helper/src/protocol.rs"]
pub(crate) mod protocol;

pub mod commands;
mod helper_client;
mod install;
pub mod models;
mod supervisor;

pub use supervisor::{spawn, Engine};
