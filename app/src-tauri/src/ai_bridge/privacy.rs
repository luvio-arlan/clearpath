//! Final egress policy for tool results and diagnostic errors, before bridge serialization.
use serde_json::Value;

pub(super) fn text(s: &str) -> String {
    if s.contains("://") || s.contains("/Users/") || s.contains("-----BEGIN") {
        return "[已隐藏]".into();
    }
    crate::storage::log::redact(s)
}

fn private(key: &str) -> bool {
    let k = key.to_ascii_lowercase().replace(['_', '-'], "");
    matches!(
        k.as_str(),
        "yaml"
            | "extrayaml"
            | "rawcontent"
            | "userinfo"
            | "note"
            | "lasterror"
            | "ssid"
            | "bssid"
            | "authorization"
            | "headers"
            | "body"
            | "processpath"
            | "password"
            | "passwd"
            | "cookie"
            | "privatekey"
            | "secret"
            | "url"
            | "username"
            | "uuid"
    ) || k.ends_with("token")
        || k.ends_with("apikey")
        || k.ends_with("keypath")
}

pub(super) fn clean(v: &mut Value) {
    match v {
        Value::Object(m) => {
            m.retain(|key, _| !private(key) && text(key) == *key);
            m.values_mut().for_each(clean);
        }
        Value::Array(values) => values.iter_mut().for_each(clean),
        Value::String(s) => *s = text(s),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_values_and_dynamic_keys_do_not_leak() {
        let mut v = serde_json::json!({
            "extraYaml":"bad", "private_key":"bad", "nested":[{"api-key":"bad","accessToken":"bad",
            "name":"https://example.invalid/bad", "note":"bad", "status":200}],
            "https://example.invalid/bad":"bad", "line":"authorization: Bearer bad",
            "ip":"192.0.2.42", "message":"[2001:db8::1]"
        });
        clean(&mut v);
        assert_eq!(v["nested"][0]["status"], 200);
        for raw in ["bad", "192.0.2.42", "2001:db8::1"] {
            assert!(!v.to_string().contains(raw));
        }
    }
}
