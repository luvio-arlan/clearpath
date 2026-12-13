use crate::subscription::uri::{decode_base64_lossy, percent_decode};
use reqwest::header::HeaderMap;

pub fn mask_url(raw: &str) -> String {
    let Ok(url) = reqwest::Url::parse(raw) else {
        return "已配置订阅链接".to_string();
    };
    let host = url.host_str().unwrap_or("unknown");
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    format!("{}://{host}{port}/•••", url.scheme())
}

pub fn default_name_from_url(raw: &str) -> String {
    reqwest::Url::parse(raw)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .map(|h| crate::validate::label(&h))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "自定义订阅".to_string())
}

pub fn extract_remote_title(headers: &HeaderMap) -> Option<String> {
    if let Some(title) = headers
        .get("profile-title")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_profile_title)
    {
        return Some(title);
    }
    headers
        .get("content-disposition")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_content_disposition_filename)
}

fn parse_profile_title(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let decoded = if let Some(rest) = trimmed
        .get(..7)
        .filter(|prefix| prefix.eq_ignore_ascii_case("base64:"))
        .and_then(|_| trimmed.get(7..))
    {
        decode_base64_lossy(rest.trim())?
    } else {
        trimmed.to_string()
    };
    let clean = crate::validate::label(&decoded);
    (!clean.is_empty()).then_some(clean)
}

fn strip_config_ext(name: &str) -> &str {
    for ext in [".yaml", ".yml", ".json", ".conf", ".txt"] {
        if let Some(split) = name.len().checked_sub(ext.len()) {
            if split > 0
                && name.is_char_boundary(split)
                && name[split..].eq_ignore_ascii_case(ext)
            {
                return &name[..split];
            }
        }
    }
    name
}

fn parse_content_disposition_filename(raw: &str) -> Option<String> {
    let mut fallback: Option<String> = None;
    for part in raw.split(';') {
        let Some((k, v)) = part.split_once('=') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim().trim_matches('"');
        if key.eq_ignore_ascii_case("filename*") {
            let encoded = val
                .split_once("''")
                .map(|(_, rest)| rest)
                .unwrap_or(val);
            let decoded = percent_decode(encoded);
            let clean = crate::validate::label(strip_config_ext(decoded.trim()));
            if !clean.is_empty() {
                return Some(clean);
            }
        } else if key.eq_ignore_ascii_case("filename") && fallback.is_none() {
            let decoded = percent_decode(val);
            let clean = crate::validate::label(strip_config_ext(decoded.trim()));
            if !clean.is_empty() {
                fallback = Some(clean);
            }
        }
    }
    fallback
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::HeaderValue;

    #[test]
    fn decodes_base64_and_plain_profile_title() {
        let mut h = HeaderMap::new();
        h.insert(
            "profile-title",
            HeaderValue::from_static("base64:8J+HuvCfh7ggTG9zIEFuZ2VsZXMgwrcgR0xJREUgOTkyOQ=="),
        );
        assert_eq!(
            extract_remote_title(&h).as_deref(),
            Some("🇺🇸 Los Angeles · GLIDE 9929")
        );

        let mut plain = HeaderMap::new();
        plain.insert("profile-title", HeaderValue::from_static("San Jose"));
        assert_eq!(extract_remote_title(&plain).as_deref(), Some("San Jose"));
    }

    #[test]
    fn falls_back_to_content_disposition_and_strips_ext() {
        let mut h = HeaderMap::new();
        h.insert(
            "content-disposition",
            HeaderValue::from_static(
                "attachment; filename*=UTF-8''%F0%9F%87%BA%F0%9F%87%B8%20Los%20Angeles%20%C2%B7%20GLIDE%209929.yaml",
            ),
        );
        assert_eq!(
            extract_remote_title(&h).as_deref(),
            Some("🇺🇸 Los Angeles · GLIDE 9929")
        );

        let mut quoted = HeaderMap::new();
        quoted.insert(
            "content-disposition",
            HeaderValue::from_static("attachment; filename=\"tokyo-node.yml\""),
        );
        assert_eq!(
            extract_remote_title(&quoted).as_deref(),
            Some("tokyo-node")
        );
    }

    #[test]
    fn prefers_profile_title_over_content_disposition() {
        let mut h = HeaderMap::new();
        h.insert("profile-title", HeaderValue::from_static("Primary Title"));
        h.insert(
            "content-disposition",
            HeaderValue::from_static("attachment; filename=\"fallback.yaml\""),
        );
        assert_eq!(extract_remote_title(&h).as_deref(), Some("Primary Title"));
    }

    #[test]
    fn handles_non_ascii_filenames_without_char_boundary_panic() {
        assert_eq!(strip_config_ext("节点.yml"), "节点");
        assert_eq!(strip_config_ext("节点订阅"), "节点订阅");
        assert_eq!(strip_config_ext("日本专线.YAML"), "日本专线");
        assert_eq!(parse_profile_title("日本节点订阅").as_deref(), Some("日本节点订阅"));
    }
}
