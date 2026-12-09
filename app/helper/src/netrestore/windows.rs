use super::Snapshot;

/// wintun routes and adapter DNS vanish with the adapter when the core exits, so Windows only
/// needs the resolver cache flushed to drop fake-ip answers.
pub async fn restore(_snap: Option<&Snapshot>) -> Vec<String> {
    let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let ipconfig = format!(r"{system}\System32\ipconfig.exe");
    let (ok, _) = crate::sys::run(&ipconfig, &["/flushdns"]).await;
    vec![format!("dns cache flushed={ok}")]
}
