use super::headers;
use super::models::SubscriptionUserInfo;
use super::parser::parse_subscription_userinfo;
use reqwest::Client;
use std::sync::OnceLock;
use std::time::Duration;

pub(crate) const MAX_SUB_BODY_BYTES: usize = 4 * 1024 * 1024;
static SUB_HTTP_CLIENT: OnceLock<Client> = OnceLock::new();

fn sub_http_client() -> Result<&'static Client, String> {
    if SUB_HTTP_CLIENT.get().is_none() {
        let client = crate::platform::http::client_builder()
            .redirect(reqwest::redirect::Policy::limited(5))
            .timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(8))
            .user_agent("clash-verge/v2.2.3")
            .build()
            .map_err(|_| "初始化订阅 HTTP 客户端失败".to_string())?;
        let _ = SUB_HTTP_CLIENT.set(client);
    }
    SUB_HTTP_CLIENT
        .get()
        .ok_or_else(|| "订阅 HTTP 客户端不可用".to_string())
}

pub(super) struct FetchedSubscription {
    pub raw_text: String,
    pub user_info: Option<SubscriptionUserInfo>,
    pub update_interval_hours: Option<u32>,
    pub remote_title: Option<String>,
}

pub(super) async fn fetch_subscription_url(url: &str) -> Result<FetchedSubscription, String> {
    let valid_url = crate::validate::http_url(url, "subscriptionUrl")?;
    let client = sub_http_client()?;
    let mut resp = client
        .get(&valid_url)
        .send()
        .await
        .map_err(|e| {
            format!(
                "拉取订阅失败（{}），请检查网络或订阅链接",
                crate::local_probe::describe_http_error(&e)
            )
        })?;
    if !resp.status().is_success() {
        return Err(format!("订阅服务器返回 HTTP {}", resp.status().as_u16()));
    }
    if resp
        .content_length()
        .is_some_and(|len| len > MAX_SUB_BODY_BYTES as u64)
    {
        return Err("订阅内容超过 4 MiB 安全上限".to_string());
    }
    let user_info = resp
        .headers()
        .get("subscription-userinfo")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_subscription_userinfo);
    let update_interval_hours = resp
        .headers()
        .get("profile-update-interval")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u32>().ok())
        .map(|h| h.clamp(1, 720));
    let remote_title = headers::extract_remote_title(resp.headers());

    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取订阅响应体失败（{}）", crate::local_probe::describe_http_error(&e)))?
    {
        if buf.len().saturating_add(chunk.len()) > MAX_SUB_BODY_BYTES {
            return Err("订阅内容超过 4 MiB 安全上限".to_string());
        }
        buf.extend_from_slice(&chunk);
    }
    let text = String::from_utf8(buf).map_err(|_| "订阅响应不是有效的 UTF-8 文本".to_string())?;
    Ok(FetchedSubscription {
        raw_text: text,
        user_info,
        update_interval_hours,
        remote_title,
    })
}

/// 轻量探测：只读取 `subscription-userinfo` 响应头，不下载正文。
pub(super) async fn fetch_subscription_userinfo(url: &str) -> Result<Option<SubscriptionUserInfo>, String> {
    let valid_url = crate::validate::http_url(url, "subscriptionUrl")?;
    let resp = sub_http_client()?
        .get(&valid_url)
        .send()
        .await
        .map_err(|e| format!("探测订阅用量失败（{}）", crate::local_probe::describe_http_error(&e)))?;
    if !resp.status().is_success() {
        return Err(format!("订阅服务器返回 HTTP {}", resp.status().as_u16()));
    }
    Ok(resp
        .headers()
        .get("subscription-userinfo")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_subscription_userinfo))
}
