use crate::storage::{self, BackupBundle, RestoreSummary, WebDavConfig, WebDavStatus};
use age::secrecy::SecretString;
use reqwest::{header, Client, Method, Response, StatusCode, Url};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use uuid::Uuid;
use std::net::IpAddr;
use std::time::Duration;

const DIR: &str = "clearpath";
const INDEX: &str = "snapshots.json";
const LEGACY: &str = "clearpath-backup.json";
const MAX_ENCRYPTED: usize = storage::MAX_BUNDLE_BYTES + 64 * 1024;
static TRANSFER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Serialize, Deserialize)]
struct Snapshots {
    latest: String,
    previous: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RestoreSource { Latest, Previous, Legacy }

fn snapshot_file(id: &str) -> Result<String, String> {
    let id = Uuid::parse_str(id).map_err(|_| "云端快照索引无效")?;
    Ok(format!("{id}.age"))
}

fn seal(data: &[u8], key: String) -> Result<Vec<u8>, String> {
    if data.len() > storage::MAX_BUNDLE_BYTES {
        return Err("备份内容超过 64 MiB".into());
    }
    let mut recipient = age::scrypt::Recipient::new(SecretString::from(key));
    recipient.set_work_factor(17);
    age::encrypt(&recipient, data).map_err(|_| "加密备份失败".into())
}

fn unseal(data: &[u8], key: String) -> Result<Vec<u8>, String> {
    let mut identity = age::scrypt::Identity::new(SecretString::from(key));
    identity.set_max_work_factor(17);
    age::decrypt(&identity, data).map_err(|_| "备份口令不正确或文件已损坏".into())
}

// 明文 http 只放行局域网与本机，公网 WebDAV 必须 https，避免订阅地址被链路窃听。
fn check_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|_| "WebDAV 地址格式无效".to_string())?;
    if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("请使用不带账号、密码、查询参数或片段的 WebDAV 目录地址".into());
    }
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
    let mut url = base.clone();
    url.path_segments_mut().map_err(|_| "WebDAV 路径无效")?.pop_if_empty().extend(tail.split('/'));
    Ok(url)
}

fn client() -> Result<Client, String> {
    crate::platform::http::client_builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(8))
        .user_agent(concat!("clearpath/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| "无法初始化 WebDAV 客户端".into())
}

fn http_err(status: StatusCode) -> String {
    match status.as_u16() {
        300..=399 => "WebDAV 发生重定向，请直接填写最终目录地址".into(),
        412 => "其他设备已更新云端备份，请重试".into(),
        401 | 403 => "WebDAV 账号或密码错误".into(),
        404 => "云端还没有 Clearpath 备份".into(),
        507 => "WebDAV 空间不足".into(),
        code => format!("WebDAV 返回 HTTP {code}"),
    }
}

async fn loaded() -> Result<(WebDavConfig, Url), String> {
    let cfg = tokio::task::spawn_blocking(storage::load_webdav).await.map_err(|e| e.to_string())?;
    if cfg.url.is_empty() || cfg.username.is_empty() || cfg.password.is_empty() {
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
    let _guard = TRANSFER.try_lock().map_err(|_| "正在处理备份，请稍后再保存")?;
    let url = check_url(&url)?.to_string();
    if username.trim().is_empty() {
        return Err("请填写 WebDAV 账号".into());
    }
    let password = password.filter(|p| !p.is_empty());
    tokio::task::spawn_blocking(move || storage::save_webdav(&url, &username, password.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

struct Cloud {
    cfg: WebDavConfig,
    base: Url,
    http: Client,
}

impl Cloud {
    async fn open() -> Result<Self, String> {
        let (cfg, base) = loaded().await?;
        Ok(Self { cfg, base, http: client()? })
    }

    fn request(&self, method: Method, file: &str) -> Result<reqwest::RequestBuilder, String> {
        Ok(self.http.request(method, join(&self.base, &format!("{DIR}/{file}"))?)
            .basic_auth(&self.cfg.username, Some(&self.cfg.password)))
    }

    async fn send(req: reqwest::RequestBuilder) -> Result<Response, String> {
        req.send().await.map_err(|e| format!("WebDAV 连接失败（{}）", crate::local_probe::describe_http_error(&e)))
    }

    async fn read(resp: Response, limit: usize) -> Result<Vec<u8>, String> {
        if !resp.status().is_success() {
            return Err(http_err(resp.status()));
        }
        if resp.content_length().is_some_and(|n| n > limit as u64) {
            return Err("云端备份文件过大".into());
        }
        crate::local_probe::bounded_body(resp, limit).await
    }

    async fn index(&self) -> Result<Option<(Snapshots, Option<header::HeaderValue>)>, String> {
        let resp = Self::send(self.request(Method::GET, INDEX)?.header(header::CACHE_CONTROL, "no-cache")).await?;
        if resp.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let tag = resp.headers().get(header::ETAG).filter(|v| !v.as_bytes().starts_with(b"W/")).cloned();
        let bytes = Self::read(resp, 4096).await?;
        let index: Snapshots = serde_json::from_slice(&bytes).map_err(|_| "云端快照索引无效")?;
        snapshot_file(&index.latest)?;
        Ok(Some((index, tag)))
    }

    async fn get(&self, file: &str, limit: usize) -> Result<Vec<u8>, String> {
        Self::read(Self::send(self.request(Method::GET, file)?).await?, limit).await
    }

    async fn put(req: reqwest::RequestBuilder, data: Vec<u8>) -> Result<(), String> {
        let resp = Self::send(req.body(data)).await?;
        if !resp.status().is_success() {
            return Err(http_err(resp.status()));
        }
        Ok(())
    }

    async fn upload(&self, data: Vec<u8>) -> Result<(), String> {
        let mkcol = Method::from_bytes(b"MKCOL").map_err(|_| "WebDAV 操作不可用")?;
        let status = Self::send(self.request(mkcol, "")?).await?.status();
        if !status.is_success() && status != StatusCode::METHOD_NOT_ALLOWED {
            return Err(http_err(status));
        }
        let mut publish = self.request(Method::PUT, INDEX)?.header(header::CONTENT_TYPE, "application/json");
        let previous = match self.index().await? {
            Some((index, tag)) => {
                if let Some(etag) = tag {
                    publish = publish.header(header::IF_MATCH, etag);
                }
                Some(index.latest)
            }
            None => {
                publish = publish.header(header::IF_NONE_MATCH, "*");
                None
            }
        };
        let latest = Uuid::new_v4().to_string();
        let file = snapshot_file(&latest)?;
        let req = self.request(Method::PUT, &file)?.header(header::IF_NONE_MATCH, "*")
            .header(header::CONTENT_TYPE, "application/octet-stream");
        let data = bytes::Bytes::from(data);
        let resp = Self::send(req.body(data.clone())).await?;
        if !resp.status().is_success() {
            return Err(http_err(resp.status()));
        }
        // Keep the previous index intact until the new remote object passes a full read-back.
        if self.get(&file, MAX_ENCRYPTED).await?.as_slice() != data.as_ref() {
            return Err("云端文件核验失败，未切换备份版本".into());
        }
        let index = Snapshots { latest, previous };
        Self::put(publish, serde_json::to_vec(&index).map_err(|_| "生成快照索引失败")?).await
    }
}

#[tauri::command]
pub async fn webdav_backup(passphrase: String) -> Result<WebDavStatus, String> {
    let _guard = TRANSFER.try_lock().map_err(|_| "已有备份或恢复任务正在进行")?;
    let cloud = Cloud::open().await?;
    if passphrase.trim().chars().count() < 12 || passphrase == cloud.cfg.password {
        return Err("请使用至少 12 个字符的独立备份口令，不能与 WebDAV 密码相同".into());
    }
    let (at, data) = tokio::task::spawn_blocking(move || {
        let bundle = storage::build_bundle()?;
        let json = serde_json::to_vec(&bundle).map_err(|_| "备份序列化失败")?;
        Ok::<_, String>((bundle.created_at, seal(&json, passphrase)?))
    }).await.map_err(|_| "备份打包任务失败")??;
    cloud.upload(data).await?;
    tokio::task::spawn_blocking(move || storage::mark_backup_done(&at, &cloud.cfg))
        .await.map_err(|_| "记录备份时间失败")??;
    webdav_status().await
}

#[tauri::command]
pub async fn webdav_restore(
    source: RestoreSource,
    passphrase: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<crate::state::CockpitState>>,
) -> Result<RestoreSummary, String> {
    use tauri::Emitter;
    let _guard = TRANSFER.try_lock().map_err(|_| "已有备份或恢复任务正在进行")?;
    let cloud = Cloud::open().await?;
    let encrypted = !matches!(source, RestoreSource::Legacy);
    let bytes = if encrypted {
        let (index, _) = cloud.index().await?.ok_or("没有加密快照，如需迁移请选择旧版备份")?;
        let id = if matches!(source, RestoreSource::Previous) {
            index.previous.ok_or("尚无上一份快照")?
        } else { index.latest };
        cloud.get(&snapshot_file(&id)?, MAX_ENCRYPTED).await?
    } else {
        cloud.get(LEGACY, storage::MAX_BUNDLE_BYTES).await?
    };
    let bundle = tokio::task::spawn_blocking(move || {
        let json = if encrypted { unseal(&bytes, passphrase)? } else { bytes };
        if json.len() > storage::MAX_BUNDLE_BYTES {
            return Err("解密后备份超出 64 MiB 上限".to_string());
        }
        serde_json::from_slice::<BackupBundle>(&json).map_err(|_| "无效的 Clearpath 备份".to_string())
    }).await.map_err(|_| "读取备份任务失败")??;
    let _change = state.node_change_lock.lock().await;
    let _op = state.engine.op_lock.try_lock().map_err(|_| "引擎忙，请稍后再恢复")?;
    if state.engine.snapshot().await.phase.is_transient() {
        return Err("引擎正在切换，请稍后再恢复".into());
    }
    let summary = tokio::task::spawn_blocking(move || storage::restore_bundle(bundle))
        .await
        .map_err(|_| "恢复任务异常")??;
    let (nodes, cfg) = tokio::task::spawn_blocking(|| (storage::load_nodes(), storage::load_custom_config()))
        .await
        .map_err(|_| "重载已恢复配置失败")?;
    {
        let mut guard = state.nodes.write().await;
        *guard = nodes.clone();
    }
    let next_active = {
        let mut active = state.active_node_id.write().await;
        if active.as_ref().is_none_or(|id| !nodes.iter().any(|n| &n.id == id)) {
            *active = nodes.first().map(|n| n.id.clone());
        }
        active.clone()
    };
    let _ = app.emit("cockpit://nodes-updated", &nodes);
    let _ = app.emit("cockpit://active-node-updated", &next_active);
    let _ = app.emit("cockpit://subscriptions-changed", ());
    state.engine.sync_config(&app, &cfg).await;
    state.poll_wake.notify_one();
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypted_snapshot_is_authenticated_and_portable() {
        let key = "offline test fixture".to_string();
        let sample = b"synthetic profile content";
        let data = seal(sample, key.clone()).unwrap();
        assert!(data.starts_with(b"age-encryption.org/"));
        assert!(!data.windows(sample.len()).any(|w| w == sample));
        assert_eq!(unseal(&data, key.clone()).unwrap(), sample);
        assert!(unseal(&data, "wrong key".to_string()).is_err());
        assert!(unseal(&data[..data.len() - 1], key).is_err());
    }

    #[test]
    fn validates_target_and_snapshot_identity() {
        for bad in ["https://user@example.invalid", "https://example.invalid/?x", "https://example.invalid/#fragment"] {
            assert!(check_url(bad).is_err());
        }
        assert!(snapshot_file("not-a-uuid").is_err());
        assert!(snapshot_file(&Uuid::new_v4().to_string()).unwrap().ends_with(".age"));
    }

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
