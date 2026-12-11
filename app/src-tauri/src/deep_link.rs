use crate::state::CockpitState;
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

/// `clash://install-config?url=…&name=…`（Clash Verge / Mihomo Party / 机场面板通用）与同格式的 `clearpath://`。
/// 只把订阅地址交给前端导入窗口，由用户确认后才拉取，外部网页不能静默写入订阅。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeepLinkImport {
    pub url: String,
    pub name: Option<String>,
}

const SCHEMES: [&str; 3] = ["clash", "clearpath", "mihomo"];
const EVENT: &str = "cockpit://deep-link-import";

static PENDING: Mutex<Option<DeepLinkImport>> = Mutex::new(None);

pub fn parse(raw: &str) -> Option<DeepLinkImport> {
    let url = reqwest::Url::parse(raw.trim()).ok()?;
    if !SCHEMES.contains(&url.scheme()) {
        return None;
    }
    let action = url.host_str().unwrap_or_default().to_string() + url.path();
    if action.trim_matches('/') != "install-config" {
        return None;
    }
    let mut sub = None;
    let mut name = None;
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "url" => sub = Some(v.trim().to_string()),
            "name" => name = Some(crate::validate::label(&v)).filter(|n| !n.is_empty()),
            _ => {}
        }
    }
    let sub = sub?;
    let parsed = reqwest::Url::parse(&sub).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return None;
    }
    Some(DeepLinkImport { url: sub, name })
}

pub fn handle(app: &AppHandle, raw: &str) {
    let Some(req) = parse(raw) else {
        crate::storage::log::record("warn", "ignored unsupported deep link");
        return;
    };
    if let Ok(mut slot) = PENDING.lock() {
        *slot = Some(req.clone());
    }
    if let Some(state) = app.try_state::<Arc<CockpitState>>() {
        crate::tray::show_main_window_internal(app, &state);
    }
    let _ = app.emit_to("main", EVENT, req);
}

pub fn take_pending() -> Option<DeepLinkImport> {
    PENDING.lock().ok().and_then(|mut slot| slot.take())
}

pub mod commands {
    #[tauri::command]
    pub async fn take_deep_link_import() -> Result<Option<super::DeepLinkImport>, String> {
        Ok(super::take_pending())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_install_config_links_and_rejects_others() {
        let r = parse("clash://install-config?url=https%3A%2F%2Fsub.example.com%2Fapi%3Ftoken%3Dx&name=%E6%9C%BA%E5%9C%BA").unwrap();
        assert_eq!(r.url, "https://sub.example.com/api?token=x");
        assert_eq!(r.name.as_deref(), Some("机场"));
        assert!(parse("clearpath://install-config?url=http://10.0.0.2/sub").is_some());
        assert!(parse("clash://install-config?url=file:///etc/passwd").is_none());
        assert!(parse("clash://other?url=https://a.com").is_none());
        assert!(parse("https://install-config?url=https://a.com").is_none());
        assert!(parse("clash://install-config").is_none());
    }
}
