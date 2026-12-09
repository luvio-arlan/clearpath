use super::eval::{
    build_ai_risk_items, extract_youtube_gl, normalize_cc, parse_google_jump_gl,
};
use super::{no_redirect_client, unavailable_radar};
use crate::models::{IpCareAiRiskItem, IpCareGoogleRadar, NodeConfig};
use crate::ssh::{self, SshMode};
use reqwest::Client;
use std::time::Duration;

pub(crate) const SSH_EXIT_PROBE_SCRIPT: &str = r#"
command -v curl >/dev/null 2>&1 || exit 127
export LC_ALL=C
curl_probe() { curl -q --suppress-connect-headers "$@"; }
UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
extract_yt_gl() {
  body=$(printf '%s' "$1" | tr '\n' ' ')
  for key in GL INNERTUBE_CONTEXT_GL contentRegion countryCode; do
    cc=$(printf '%s' "$body" | grep -oE "\"$key\"[[:space:]]*:[[:space:]]*\"[A-Za-z]{2}\"" | head -n 1 | sed -E 's/.*"([A-Za-z]{2})"$/\1/')
    if [ -n "$cc" ]; then printf '%s' "$cc"; return; fi
  done
}
printf 'G_JUMP=%s\n' "$(curl_probe -4 -sI -m 5 "http://www.google.com/" 2>/dev/null | grep -i '^location:' | head -n 1 | cut -d: -f2- | tr -d '\r')"
echo "YT_PREM=$(extract_yt_gl "$(curl_probe -4 -fsL --proto-redir '=https' -m 7 -A "$UA" "https://www.youtube.com/premium" 2>/dev/null | head -c 262144)")"
echo "YT_MUSIC=$(extract_yt_gl "$(curl_probe -4 -fsL --proto-redir '=https' -m 7 -A "$UA" "https://music.youtube.com/" 2>/dev/null | head -c 262144)")"
GPT_TR=$(curl_probe -4 -fs -m 5 "https://chatgpt.com/cdn-cgi/trace" 2>/dev/null | head -c 4096)
printf 'GPT_LOC=%s\n' "$(printf '%s\n' "$GPT_TR" | awk -F= '/^loc=/{print $2; exit}' | tr -d '\r')"
printf 'GPT_WARP=%s\n' "$(printf '%s\n' "$GPT_TR" | awk -F= '/^warp=/{print $2; exit}' | tr -d '\r')"
GPT_HDR=$(curl_probe -4 -sI -m 5 -A "$UA" "https://chatgpt.com/" 2>/dev/null | tr -d '\r')
printf 'GPT_CODE=%s\n' "$(printf '%s\n' "$GPT_HDR" | awk 'NR==1{print $2}')"
printf 'GPT_CF=%s\n' "$(printf '%s\n' "$GPT_HDR" | grep -i '^cf-mitigated:' | head -n 1 | cut -d: -f2-)"
CL_TR=$(curl_probe -4 -fs -m 5 "https://claude.ai/cdn-cgi/trace" 2>/dev/null | head -c 4096)
printf 'CLAUDE_LOC=%s\n' "$(printf '%s\n' "$CL_TR" | awk -F= '/^loc=/{print $2; exit}' | tr -d '\r')"
printf 'CLAUDE_WARP=%s\n' "$(printf '%s\n' "$CL_TR" | awk -F= '/^warp=/{print $2; exit}' | tr -d '\r')"
CA_HDR=$(curl_probe -4 -sI -m 5 -A "$UA" "https://api.anthropic.com/" 2>/dev/null | tr -d '\r')
printf 'CLAUDE_API_CODE=%s\n' "$(printf '%s\n' "$CA_HDR" | awk 'NR==1{print $2}')"
printf 'CLAUDE_API_CF=%s\n' "$(printf '%s\n' "$CA_HDR" | grep -i '^cf-mitigated:' | head -n 1 | cut -d: -f2-)"
GM_HDR=$(curl_probe -4 -sI -m 5 -A "$UA" "https://gemini.google.com/" 2>/dev/null | tr -d '\r')
printf 'GEMINI_CODE=%s\n' "$(printf '%s\n' "$GM_HDR" | awk 'NR==1{print $2}')"
printf 'GEMINI_LOC=%s\n' "$(printf '%s\n' "$GM_HDR" | grep -i '^location:' | head -n 1 | cut -d: -f2-)"
if command -v python3 >/dev/null 2>&1; then
  PORT25=$(python3 -I -c '
import socket
try:
    s = socket.create_connection(("aspmx.l.google.com", 25), timeout=2)
    s.close(); print("open")
except Exception:
    print("blocked")
' 2>/dev/null)
  echo "PORT25=${PORT25:-unknown}"
else
  echo "PORT25=unknown"
fi
"#;

pub(crate) struct ExitProbeData {
    pub(crate) probe_mode: String,
    pub(crate) google_radar: IpCareGoogleRadar,
    pub(crate) ai_risks: Vec<IpCareAiRiskItem>,
    pub(crate) port25_outbound: String,
}

pub(crate) async fn probe_exit_perspective(
    node: &NodeConfig,
    ip_str: &str,
) -> ExitProbeData {
    if let Some(ssh_data) = probe_via_ssh(node).await {
        return ssh_data;
    }
    if let Some(client) = no_redirect_client() {
        if crate::local_probe::fetch_exit_ipv4(client).await.as_deref() == Some(ip_str) {
            return probe_via_local_proxy(client).await;
        }
    }
    ExitProbeData {
        probe_mode: "local-only".into(),
        google_radar: unavailable_radar("SSH 不可达且本机未走此节点代理，仅完成外部只读情报"),
        ai_risks: [("chatgpt", "ChatGPT"), ("claude", "Claude"), ("gemini", "Gemini")]
            .into_iter()
            .map(|(k, name)| IpCareAiRiskItem {
                key: k.into(),
                name: name.into(),
                status: "unavailable".into(),
                http_code: None,
                region: None,
                detail: "需要 SSH 或本机代理指向此节点".into(),
            })
            .collect(),
        port25_outbound: "unknown".into(),
    }
}

async fn probe_via_ssh(node: &NodeConfig) -> Option<ExitProbeData> {
    let cmd = ssh::command(
        node,
        SshMode::Multiplexed { persist_secs: 180 },
        &[],
        SSH_EXIT_PROBE_SCRIPT,
    )
    .ok()?;
    let output = ssh::run_output_bounded(cmd, Duration::from_secs(55), 256 * 1024)
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_exit_probe(&output.stdout)
}

fn parse_exit_probe(stdout: &[u8]) -> Option<ExitProbeData> {
    let kv = crate::ssh_audit::parse_probe_fields(stdout, &[
        "G_JUMP", "YT_PREM", "YT_MUSIC", "GPT_LOC", "GPT_WARP", "GPT_CODE", "GPT_CF",
        "CLAUDE_LOC", "CLAUDE_WARP", "CLAUDE_API_CODE", "CLAUDE_API_CF",
        "GEMINI_CODE", "GEMINI_LOC", "PORT25",
    ])?;
    let get = |k: &str| kv.get(k).map(String::as_str).unwrap_or("");
    let ai_risks = build_ai_risk_items(
        get("GPT_CODE").parse().ok(),
        normalize_cc(Some(get("GPT_LOC"))),
        (!get("GPT_WARP").is_empty()).then(|| get("GPT_WARP").to_string()),
        get("GPT_CF"),
        normalize_cc(Some(get("CLAUDE_LOC"))),
        (!get("CLAUDE_WARP").is_empty()).then(|| get("CLAUDE_WARP").to_string()),
        get("CLAUDE_API_CODE").parse().ok(),
        get("CLAUDE_API_CF"),
        get("GEMINI_CODE").parse().ok(),
        get("GEMINI_LOC"),
    );
    let port25_outbound = match get("PORT25") {
        "open" => "open",
        "blocked" => "blocked",
        _ => "unknown",
    }
    .to_string();

    let google_radar = IpCareGoogleRadar {
        source: "ssh".into(),
        google_jump_gl: parse_google_jump_gl(get("G_JUMP")),
        youtube_premium_gl: normalize_cc(Some(get("YT_PREM"))),
        youtube_music_gl: normalize_cc(Some(get("YT_MUSIC"))),
        status: "unavailable".into(),
        summary: String::new(),
    };
    if google_radar.google_jump_gl.is_none()
        && google_radar.youtube_premium_gl.is_none()
        && google_radar.youtube_music_gl.is_none()
        && ai_risks.iter().all(|r| r.http_code.is_none() && r.region.is_none())
    {
        return None;
    }
    Some(ExitProbeData {
        probe_mode: "ssh+local".into(),
        google_radar,
        ai_risks,
        port25_outbound,
    })
}

async fn probe_via_local_proxy(client: &Client) -> ExitProbeData {
    let (g_jump, yt_prem, yt_music, gpt_trace, gpt_hdr, claude_trace, claude_api, gemini_hdr) = tokio::join!(
        async {
            client
                .head("http://www.google.com/")
                .send()
                .await
                .ok()
                .and_then(|r| r.headers().get("location")?.to_str().ok().and_then(parse_google_jump_gl))
        },
        fetch_yt_gl(client, "https://www.youtube.com/premium"),
        fetch_yt_gl(client, "https://music.youtube.com/"),
        fetch_cf_trace(client, "https://chatgpt.com/cdn-cgi/trace"),
        head_status_and_header(client, "https://chatgpt.com/", "cf-mitigated"),
        fetch_cf_trace(client, "https://claude.ai/cdn-cgi/trace"),
        head_status_and_header(client, "https://api.anthropic.com/", "cf-mitigated"),
        head_status_and_header(client, "https://gemini.google.com/", "location"),
    );
    let gpt = gpt_trace.unwrap_or_default();
    let claude = claude_trace.unwrap_or_default();
    ExitProbeData {
        probe_mode: "proxy+local".into(),
        google_radar: IpCareGoogleRadar {
            source: "local-proxy".into(),
            google_jump_gl: g_jump,
            youtube_premium_gl: yt_prem,
            youtube_music_gl: yt_music,
            status: "unavailable".into(),
            summary: String::new(),
        },
        ai_risks: build_ai_risk_items(
            gpt_hdr.0, gpt.loc, gpt.warp, &gpt_hdr.1,
            claude.loc, claude.warp, claude_api.0, &claude_api.1,
            gemini_hdr.0, &gemini_hdr.1,
        ),
        port25_outbound: "unknown".into(),
    }
}

async fn fetch_yt_gl(client: &Client, url: &str) -> Option<String> {
    let body = probe_text(client, url, 262144).await?;
    extract_youtube_gl(&body)
}

#[derive(Debug, Default, Clone)]
pub(crate) struct CfTrace {
    pub ip: Option<String>,
    pub loc: Option<String>,
    pub warp: Option<String>,
}

pub(crate) fn parse_cf_trace(text: &str) -> CfTrace {
    let mut out = CfTrace::default();
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("ip=") {
            let trimmed = v.trim();
            if trimmed.parse::<std::net::IpAddr>().is_ok() {
                out.ip = Some(trimmed.to_string());
            }
        } else if let Some(v) = line.strip_prefix("loc=") {
            out.loc = normalize_cc(Some(v));
        } else if let Some(v) = line.strip_prefix("warp=") {
            out.warp = Some(v.trim().to_string());
        }
    }
    out
}

pub(crate) async fn fetch_cf_trace(client: &Client, url: &str) -> Option<CfTrace> {
    let text = probe_text(client, url, 4096).await?;
    Some(parse_cf_trace(&text))
}

pub(crate) async fn head_status_and_header(client: &Client, url: &str, hdr: &str) -> (Option<u16>, String) {
    match client.head(url).send().await {
        Ok(resp) => (
            Some(resp.status().as_u16()),
            resp.headers().get(hdr).and_then(|v| v.to_str().ok()).unwrap_or("").to_string(),
        ),
        Err(_) => (None, String::new()),
    }
}

async fn probe_text(client: &Client, url: &str, limit: usize) -> Option<String> {
    let mut response = client.get(url).send().await.ok()?;
    for _ in 0..5 {
        if !response.status().is_redirection() { break; }
        let location = response.headers().get("location")?.to_str().ok()?;
        let next = response.url().join(location).ok()?;
        if next.scheme() != "https" { return None; }
        response = client.get(next).send().await.ok()?;
    }
    if !response.status().is_success() { return None; }
    let mut bytes = Vec::new();
    while bytes.len() < limit {
        let Some(chunk) = response.chunk().await.ok()? else { break };
        bytes.extend_from_slice(&chunk[..chunk.len().min(limit - bytes.len())]);
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_exit_probe_uses_claude_trace_and_api() {
        let out = b"G_JUMP=https://www.google.com/?gl=US\nYT_PREM=US\nYT_MUSIC=US\nGPT_LOC=US\nGPT_WARP=off\nGPT_CODE=200\nGPT_CF=\nCLAUDE_LOC=US\nCLAUDE_WARP=off\nCLAUDE_API_CODE=404\nCLAUDE_API_CF=\nGEMINI_CODE=200\nGEMINI_LOC=\nPORT25=blocked\n";
        let data = parse_exit_probe(out).unwrap();
        let claude = data.ai_risks.iter().find(|r| r.key == "claude").unwrap();
        assert_eq!(claude.status, "clean");
        assert_eq!(claude.http_code, Some(404));
        assert_eq!(claude.region.as_deref(), Some("US"));
        assert_eq!(claude.detail, "API HTTP 404 · trace=US · warp=off");
        assert!(!SSH_EXIT_PROBE_SCRIPT.contains("\"https://claude.ai/\""));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn ssh_and_local_youtube_agree_and_missing_curl_fails() {
        let missing = crate::platform::process::silent_command("/bin/sh")
            .args(["-c", SSH_EXIT_PROBE_SCRIPT]).env("PATH", "").output().await.unwrap();
        assert_eq!(missing.status.code(), Some(127));
        assert!(missing.stdout.is_empty());
        let (functions, _) = SSH_EXIT_PROBE_SCRIPT.split_once("printf 'G_JUMP").unwrap();
        let script = format!("{functions}\nextract_yt_gl \"$1\"");
        for body in ["<a href='https://google.cn/'>", "ytcfg.set({\"GL\" :\n \"jp\"})",
            r#"{"countryCode":"US", "INNERTUBE_CONTEXT_GL" : "SG"}"#] {
            let out = crate::platform::process::silent_command("/bin/sh").args(["-c", &script, "sh", body])
                .output().await.unwrap();
            assert!(out.status.success());
            assert_eq!(normalize_cc(std::str::from_utf8(&out.stdout).ok()), extract_youtube_gl(body));
        }
    }
}
