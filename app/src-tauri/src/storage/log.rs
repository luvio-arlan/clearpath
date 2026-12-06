//! Local rolling log (`~/.config/clearpath/logs/clearpath.log`, one `.1` generation, 512 KB each).
//! `record` never blocks: lines go through a channel to one writer thread. IP addresses are
//! redacted before anything touches disk, so logs can ride along in the AI diagnostic package.
use chrono::Local;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddrV4};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};

const MAX_BYTES: u64 = 512 * 1024;
const MAX_LINE_CHARS: usize = 400;
static WRITER: OnceLock<Mutex<Sender<String>>> = OnceLock::new();
/// Serializes the writer thread and the synchronous panic path.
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
    format!("{} [{level}] {}", Local::now().format("%Y-%m-%d %H:%M:%S"), msg.replace('\n', " ⏎ "))
}

/// Fire-and-forget; drops the line if the writer thread cannot be started.
pub fn record(level: &str, msg: &str) {
    let line = format_line(level, msg);
    let sender = WRITER.get_or_init(|| {
        let (tx, rx) = channel::<String>();
        let _ = std::thread::Builder::new()
            .name("clearpath-log".into())
            .spawn(move || rx.into_iter().for_each(|line| append_now(&line)));
        Mutex::new(tx)
    });
    let _ = sender.lock().unwrap_or_else(|p| p.into_inner()).send(line);
}

/// Records a failed background persist that callers cannot surface to the UI.
pub fn warn_on_err<T>(what: &str, result: Result<T, String>) {
    if let Err(e) = result {
        record("warn", &format!("{what}: {e}"));
    }
}

/// Panics are written synchronously: the process may be about to exit.
pub fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        append_now(&format_line("panic", &info.to_string()));
        previous(info);
    }));
}

/// Last `n` lines across the current and previous generation (blocking; call off the async runtime).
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

/// Masks IPv4 (keeps the first octet for context) and IPv6 literals.
pub fn redact(input: &str) -> String {
    let is_addr_char = |c: char| c.is_ascii_hexdigit() || c == '.' || c == ':';
    let mut out = String::with_capacity(input.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        let trimmed = run.trim_end_matches(['.', ':']);
        match redact_token(trimmed) {
            Some(masked) => {
                out.push_str(&masked);
                out.push_str(&run[trimmed.len()..]);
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
    use super::redact;

    #[test]
    fn redacts_ipv4_sockets_and_ipv6_but_keeps_other_text() {
        assert_eq!(
            redact("ssh 203.0.113.88:22 failed; v6 2001:db8::1. ok"),
            "ssh 203.x.x.x:22 failed; v6 <ipv6>. ok"
        );
        assert_eq!(redact("v1.0.0 at 12:30:45, code deadbeef"), "v1.0.0 at 12:30:45, code deadbeef");
    }
}
