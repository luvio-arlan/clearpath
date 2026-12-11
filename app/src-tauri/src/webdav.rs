use crate::storage::{self, BackupBundle, RestoreSummary, WebDavConfig, WebDavStatus};
use reqwest::{Client, Method, StatusCode, Url};
use std::net::IpAddr;
use std::time::Duration;

const DIR: &str = "clearpath";
const FILE: &str = "clearpath-backup.json";
const MAX_BACKUP_BYTES: usize = 64 * 1024 * 1024;

// 明文 http 只放行局域网与本机，公网 WebDAV 必须 https，避免订阅地址被链路窃听。
fn check_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|_| "WebDAV 地址格式无效".to_string())?;
    let host = url.host_str().ok_or("WebDAV 地址缺少主机名")?.trim_matches(['[', ']']).to_ascii_lowercase();
    let local = host == "localhost"
        || host.ends_with(".local")
        || host.ends_with(".lan")
        || host.parse::<IpAddr>().is_ok_and(|ip| match ip {
            IpAddr::V4(v4) => v4.is_private() || v4.is_loopback() || v4.is_link_local(),
            IpAddr::V6(v6) => v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00,
        });
    match url.scheme() {
        "https" => Ok(url),
        "http" if local => Ok(url),
        "http" => Err("公网 WebDAV 请使用 https 地址".into()),
        _ => Err("WebDAV 地址需以 https:// 开头".into()),
    }
}

fn join(base: &Url, tail: &str) -> Result<Url, String> {
    let mut s = base.as_str().trim_end_matches('/').to_string();
    s.push('/');
    s.push_str(tail);
    Url::parse(&s).map_err(|e| e.to_string())
}

fn client() -> Result<Client, String> {
    crate::platform::http::client_builder()
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(8))
        .user_agent(concat!("clearpath/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())
}

fn http_err(status: StatusCode) -> String {
    match status.as_u16() {
        401 | 403 => "WebDAV 账号或密码错误".into(),
        404 => "云端还没有 Clearpath 备份".into(),
        507 => "WebDAV 空间不足".into(),
        code => format!("WebDAV 返回 HTTP {code}"),
    }
}

async fn loaded() -> Result<(WebDavConfig, Url), String> {
    let cfg = tokio::task::spawn_blocking(storage::load_webdav).await.map_err(|e| e.to_string())?;
    if cfg.url.is_empty() || cfg.username.is_empty() {
        return Err("请先填写 WebDAV 地址与账号".into());
    }
    let base = check_url(&cfg.url)?;
    Ok((cfg, base))
}

#[tauri::command]
pub async fn webdav_status() -> Result<WebDavStatus, String> {
    tokio::task::spawn_blocking(storage::webdav_status).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn webdav_save(url: String, username: String, password: Option<String>) -> Result<WebDavStatus, String> {
    check_url(&url)?;
    if username.trim().is_empty() {
        return Err("请填写 WebDAV 账号".into());
    }
    let password = password.filter(|p| !p.is_empty());
    tokio::task::spawn_blocking(move || storage::save_webdav(&url, &username, password.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn webdav_backup() -> Result<WebDavStatus, String> {
    let (cfg, base) = loaded().await?;
    let bundle = tokio::task::spawn_blocking(storage::build_bundle).await.map_err(|e| e.to_string())?;
    let body = serde_json::to_vec(&bundle).map_err(|e| e.to_string())?;
    let http = client()?;
    let dir = join(&base, &format!("{DIR}/"))?;
    let mkcol = Method::from_bytes(b"MKCOL").map_err(|e| e.to_string())?;
    // 目录已存在时服务端返回 405，属正常情况。
    let _ = http.request(mkcol, dir).basic_auth(&cfg.username, Some(&cfg.password)).send().await;
    let resp = http
        .put(join(&base, &format!("{DIR}/{FILE}"))?)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .header("Content-Type", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("连接 WebDAV 失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(http_err(resp.status()));
    }
    let at = bundle.created_at.clone();
    tokio::task::spawn_blocking(move || storage::mark_backup_done(&at)).await.map_err(|e| e.to_string())??;
    webdav_status().await
}

#[tauri::command]
pub async fn webdav_restore() -> Result<RestoreSummary, String> {
    let (cfg, base) = loaded().await?;
    let resp = client()?
        .get(join(&base, &format!("{DIR}/{FILE}"))?)
        .basic_auth(&cfg.username, Some(&cfg.password))
        .send()
        .await
        .map_err(|e| format!("连接 WebDAV 失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(http_err(resp.status()));
    }
    if resp.content_length().is_some_and(|n| n > MAX_BACKUP_BYTES as u64) {
        return Err("云端备份文件过大".into());
    }
    let bytes = resp.bytes().await.map_err(|e| format!("下载备份失败：{e}"))?;
    if bytes.len() > MAX_BACKUP_BYTES {
        return Err("云端备份文件过大".into());
    }
    let bundle: BackupBundle = serde_json::from_slice(&bytes).map_err(|_| "云端文件不是有效的 Clearpath 备份".to_string())?;
    tokio::task::spawn_blocking(move || storage::restore_bundle(bundle)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_http_only_for_lan_hosts() {
        assert!(check_url("https://dav.example.com/remote.php/dav").is_ok());
        assert!(check_url("http://192.168.1.5:5005").is_ok());
        assert!(check_url("http://nas.local/dav").is_ok());
        assert!(check_url("http://dav.example.com").unwrap_err().contains("https"));
        assert!(check_url("ftp://x.com").is_err());
        let base = check_url("https://dav.example.com/dav/").unwrap();
        assert_eq!(join(&base, "clearpath/a.json").unwrap().as_str(), "https://dav.example.com/dav/clearpath/a.json");
    }
}
