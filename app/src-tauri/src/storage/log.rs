use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddrV4};
use std::path::PathBuf;
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Mutex, OnceLock};

const MAX_BYTES: u64 = 512 * 1024;
const MAX_LINE_CHARS: usize = 400;
const LOG_QUEUE_CAP: usize = 256;
static WRITER: OnceLock<Mutex<SyncSender<String>>> = OnceLock::new();
static FILE_GUARD: Mutex<()> = Mutex::new(());

fn log_file() -> PathBuf {
    super::config_dir().join("logs").join("clearpath.log")
}

fn append_now(line: &str) {
    let _guard = FILE_GUARD.lock().unwrap_or_else(|p| p.into_inner());
    let path = log_file();
    if let Some(dir) = path.parent() {
        let _ = crate::platform::fs_sec::ensure_dir_restricted(dir);
    }
    if fs::metadata(&path).is_ok_and(|m| m.len() > MAX_BYTES) {
        let _ = fs::rename(&path, path.with_extension("log.1"));
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "{line}");
    }
}

fn format_line(level: &str, msg: &str) -> String {
    let msg: String = redact(msg).chars().take(MAX_LINE_CHARS).collect();
    let stamp = crate::clock::local(time::OffsetDateTime::now_utc())
        .format(time::macros::format_description!("[year]-[month]-[day] [hour]:[minute]:[second]"))
        .unwrap_or_else(|_| crate::clock::now_rfc3339());
    format!("{stamp} [{level}] {}", msg.replace(['\n', '\r'], " ⏎ "))
}

pub fn record(level: &str, msg: &str) {
    let line = format_line(level, msg);
    let sender = WRITER.get_or_init(|| {
        let (tx, rx) = sync_channel::<String>(LOG_QUEUE_CAP);
        let _ = std::thread::Builder::new()
            .name("clearpath-log".into())
            .spawn(move || rx.into_iter().for_each(|line| append_now(&line)));
        Mutex::new(tx)
    });
    let _ = sender.lock().unwrap_or_else(|p| p.into_inner()).try_send(line);
}

const MAX_UI_SCOPE: usize = 48;

/// Webview 上报的失败；scope 来自不受信的前端，只允许短的 ASCII 标识，正文仍经 `redact` 与截断。
pub fn record_ui(scope: &str, message: &str) -> Result<(), String> {
    let valid = !scope.is_empty()
        && scope.len() <= MAX_UI_SCOPE
        && scope.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'));
    if !valid {
        return Err("invalid ui error scope".into());
    }
    record("warn", &format!("ui/{scope}: {message}"));
    Ok(())
}

pub fn warn_on_err<T>(what: &str, result: Result<T, String>) {
    if let Err(e) = result {
        record("warn", &format!("{what}: {e}"));
    }
}

pub fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        append_now(&format_line("panic", &info.to_string()));
        previous(info);
    }));
}

pub fn recent(n: usize) -> Vec<String> {
    let path = log_file();
    let mut text = fs::read_to_string(path.with_extension("log.1")).unwrap_or_default();
    text.push_str(&fs::read_to_string(&path).unwrap_or_default());
    let lines: Vec<&str> = text.lines().filter(|l| !l.is_empty()).collect();
    lines[lines.len().saturating_sub(n)..].iter().map(|l| (*l).to_string()).collect()
}

fn redact_token(token: &str) -> Option<String> {
    let mask = |ip: Ipv4Addr| format!("{}.x.x.x", ip.octets()[0]);
    if let Ok(ip) = token.parse::<Ipv4Addr>() {
        return Some(mask(ip));
    }
    if let Ok(sa) = token.parse::<SocketAddrV4>() {
        return Some(format!("{}:{}", mask(*sa.ip()), sa.port()));
    }
    (token.contains("::") || token.matches(':').count() >= 2)
        .then(|| token.parse::<Ipv6Addr>().ok().map(|_| "<ipv6>".to_string()))
        .flatten()
}

fn mask_urls(msg: &str) -> String {
    let mut out = String::with_capacity(msg.len());
    let mut rest = msg;
    while let Some(pos) = rest.find("://") {
        let start = rest[..pos]
            .char_indices()
            .rfind(|&(_, c)| !(c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')))
            .map_or(0, |(i, c)| i + c.len_utf8());
        let tail = &rest[pos + 3..];
        let end = pos + 3 + tail.find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | '`')).unwrap_or(tail.len());
        let url = rest[start..end].trim_end_matches([')', ',', ';', ':', '.', ']']);
        let scheme = &rest[start..pos];
        out.push_str(&rest[..start]);
        if start == pos {
            out.push_str("://");
            rest = tail;
            continue;
        }
        if scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https") {
            out.push_str(&crate::subscription::mask_url(url));
        } else {
            out.push_str(&format!("{scheme}://•••"));
        }
        rest = &rest[start + url.len()..];
    }
    out.push_str(rest);
    out
}

// 先处理 URL，防止合法的查询参数掩盖排错所需的状态与错误类型。
fn contains_credential(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    if lower.contains("bearer ") || lower.contains("private key-----") {
        return true;
    }
    lower.split_inclusive([':', '=', '：']).any(|piece| {
        let Some(key) = piece.strip_suffix([':', '=', '：']) else {
            return false;
        };
        let key = key.trim_end_matches(|c: char| c.is_whitespace() || matches!(c, '"' | '\''));
        [
            "authorization", "password", "passwd", "token", "secret", "cookie",
            "apikey", "api_key", "api-key", "api key", "uuid", "privatekey", "private_key",
            "private-key", "private key", "密码", "密钥", "?key", "&key"
        ].iter().any(|suffix| key.ends_with(suffix))
    })
}

pub fn redact(input: &str) -> String {
    let masked = input.contains("://").then(|| mask_urls(input));
    let input = masked.as_deref().unwrap_or(input);
    if contains_credential(input) {
        return "[含凭据信息，已隐藏]".to_string();
    }

    let is_addr_char = |c: char| c.is_ascii_hexdigit() || c == '.' || c == ':';
    let mut out = String::with_capacity(input.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        if run.is_empty() {
            return;
        }
        // 地址长度有界。先跳过大段尾部标点，避免异常日志导致反复解析越来越短的前缀。
        let mut split = run.len().min(run.trim_end_matches(['.', ':']).len() + 2);
        let mut matched = None;
        loop {
            if let Some(masked) = redact_token(&run[..split]) {
                matched = Some((masked, split));
                break;
            }
            match run.as_bytes()[..split].last() {
                Some(b'.' | b':') => split -= 1,
                _ => break,
            }
        }
        match matched {
            Some((masked, end)) => {
                out.push_str(&masked);
                out.push_str(&run[end..]);
            }
            None => out.push_str(run),
        }
        run.clear();
    };
    for c in input.chars() {
        if is_addr_char(c) {
            run.push(c);
        } else {
            flush(&mut run, &mut out);
            out.push(c);
        }
    }
    flush(&mut run, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::{record_ui, redact};

    #[test]
    fn ui_error_scope_rejects_untrusted_shapes() {
        for bad in ["", "a b", "../log", "x\nwarn", "门禁", &"s".repeat(49)] {
            assert!(record_ui(bad, "msg").is_err(), "{bad:?}");
        }
        assert!(record_ui("stability.load-report_2", "msg").is_ok());
    }

    #[test]
    fn persistent_and_live_logs_omit_links_headers_and_credentials() {
        for msg in [
            "failed to open ss://PRIVATE@demo.example",
            "open https://user:PRIVATE@demo.example/path?q=PRIVATE",
            "Cookie: session=PRIVATE",
            "Set-Cookie: demo=PRIVATE",
            r#"{"apiKey":"PRIVATE"}"#,
            "panel authorization: Basic PRIVATE",
            "Bearer PRIVATE", "user password = PRIVATE", "secret: PRIVATE",
            "uuid: PRIVATE", "api_token=PRIVATE", "密钥：PRIVATE",
            "-----BEGIN DEMO PRIVATE KEY-----\nPRIVATE\n-----END DEMO PRIVATE KEY-----",
        ] {
            assert!(!redact(msg).contains("PRIVATE"));
        }
        assert_eq!(redact("warn: auth failed at 09:52:02"), "warn: auth failed at 09:52:02");
    }

    #[test]
    fn redacts_ipv4_sockets_and_ipv6_but_keeps_other_text() {
        assert_eq!(
            redact("ssh 203.0.113.88:22 failed; v6 2001:db8::1. ok"),
            "ssh 203.x.x.x:22 failed; v6 <ipv6>. ok"
        );
        assert_eq!(
            redact("prefix 2001:db8:: and 2001:db8::. and ::1:"),
            "prefix <ipv6> and <ipv6>. and <ipv6>:"
        );
        assert_eq!(redact("v1.0.0 at 12:30:45, code deadbeef"), "v1.0.0 at 12:30:45, code deadbeef");
    }
}
