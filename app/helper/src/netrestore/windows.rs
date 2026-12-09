use super::Snapshot;

/// wintun routes and adapter DNS vanish with the adapter when the core exits, so Windows only
/// needs the resolver cache flushed to drop fake-ip answers.
pub async fn restore(_snap: Option<&Snapshot>) -> Vec<String> {
    vec![format!("dns cache flushed={}", flush_resolver().await)]
}

pub async fn flush_resolver() -> bool {
    let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let ipconfig = format!(r"{system}\System32\ipconfig.exe");
    crate::sys::run(&ipconfig, &["/flushdns"]).await.0
}
