#[path = "../../../helper/src/protocol.rs"]
pub(crate) mod protocol;

pub mod commands;
mod helper_client;
mod install;
pub mod models;
mod supervisor;
pub mod watchdog;

pub use supervisor::{spawn, Engine};

pub const SETTLE_LIMIT: std::time::Duration = std::time::Duration::from_secs(20);
