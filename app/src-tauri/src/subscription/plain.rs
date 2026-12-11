use crate::validate;

fn encode(raw: &str) -> String {
    raw.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// 静态 IP / 住宅代理商常发 `host:port:user:pass` 或 `host:port` 纯文本，按 SOCKS5 归一成 URI。
pub fn to_socks_uri(line: &str) -> Option<String> {
    if line.contains(char::is_whitespace) {
        return None;
    }
    let parts: Vec<&str> = line.split(':').collect();
    let (host, port, auth) = match parts.as_slice() {
        [h, p] => (*h, *p, None),
        [h, p, u, pw] if !u.is_empty() => (*h, *p, Some((*u, *pw))),
        _ => return None,
    };
    let host = validate::host(host).ok().filter(|h| h.contains('.'))?;
    let port = port.parse::<u16>().ok().filter(|p| *p > 0)?;
    Some(match auth {
        Some((u, pw)) => format!("socks5://{}:{}@{host}:{port}", encode(u), encode(pw)),
        None => format!("socks5://{host}:{port}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_static_ip_lines_become_socks5() {
        assert_eq!(to_socks_uri("198.51.100.8:1080:u:p@ss").as_deref(), Some("socks5://u:p%40ss@198.51.100.8:1080"));
        assert_eq!(to_socks_uri("proxy.example.com:9000").as_deref(), Some("socks5://proxy.example.com:9000"));
        for bad in ["MATCH:DIRECT", "a b:1", "1.2.3.4:0", "1.2.3.4:80:u", "port: 443", "vless://x"] {
            assert_eq!(to_socks_uri(bad), None, "{bad}");
        }
    }
}
