//! Private, short-lived UI session. The service never constructs a webview.
pub(crate) mod client;
mod router;
mod service;
mod wire;

use crate::tray::{idle::Resume, PopoverMode};
use serde::{Deserialize, Serialize};
pub(crate) use service::{action, event, main_snapshot_json, nodes_changed, visible, ServiceEmitter};

// The overview only consumes local rates, shield status and subscription usage.
// Borrow the cached fields so neither the client list nor host history is cloned.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProxySnapshot<'a> {
    node_id: &'a str,
    timestamp: i64,
    local_shield: &'a crate::models::LocalShieldStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    subscription: Option<&'a crate::subscription::models::SubscriptionLive>,
}

impl<'a> From<&'a crate::models::TelemetrySnapshot> for ProxySnapshot<'a> {
    fn from(sample: &'a crate::models::TelemetrySnapshot) -> Self {
        Self {
            node_id: &sample.node_id,
            timestamp: sample.timestamp,
            local_shield: &sample.local_shield,
            subscription: sample.subscription.as_ref(),
        }
    }
}

pub fn snapshot_json(label: &str, snap: &crate::models::TelemetrySnapshot) -> Option<String> {
    if label == "main" {
        return serde_json::to_string(snap).ok();
    }
    let mut panel = snap.clone();
    router::panel_snapshot(&mut panel);
    serde_json::to_string(&panel).ok()
}

pub fn show_main(app: &tauri::AppHandle) {
    action(app, Action::Main);
}

#[derive(Serialize, Deserialize)]
pub enum Action {
    Main,
    Panel(f64, f64, f64, f64, PopoverMode),
    Leave,
}

#[derive(Serialize, Deserialize)]
enum ToUi {
    Start(Option<Resume>, String, u64),
    Show(u64, Action),
    Event(Option<String>, String, String),
    Reply(u64, router::Reply),
    Retired,
}

#[derive(Serialize, Deserialize)]
enum ToService {
    Invoke {
        id: u64,
        main: bool,
        name: String,
        args: serde_json::Value,
    },
    Visible(u8),
    ResumeTelemetry,
    Refresh {
        main: bool,
        wake: bool,
    },
    Retire(u64, Option<Resume>),
    Open(String),
    Quit,
}
