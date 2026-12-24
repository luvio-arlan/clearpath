#!/bin/sh
# Idempotent installer for transparent subscription proxy (:2096 -> 127.0.0.1:2097).
# Compacts verbose node names (city abbreviations, strips redundant protocol suffixes) on all hosts.
# On dual-stack hosts (global IPv6 detected), also clones IPv6 nodes (Clash YAML + Base64 VLESS),
# injects DIRECT-V4 (prevents Mihomo DIRECT IPv6 dials from hitting host PF IPv6 blocks), and
# defaults PROXY to a v6/v4 url-test group.
set -eu

LISTEN_HOST="${LISTEN_HOST:-0.0.0.0}"
LISTEN_PORT="${LISTEN_PORT:-2096}"
UPSTREAM="${UPSTREAM:-http://127.0.0.1:2097}"
TARGET="/usr/local/sbin/vps-sub-dns-proxy"
UNIT="/etc/systemd/system/vps-sub-dns-proxy.service"

if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required" >&2
  exit 1
fi

TMP_PY="$(mktemp "${TARGET}.tmp.XXXXXX")"
TMP_UNIT="$(mktemp "${UNIT}.tmp.XXXXXX")"
trap 'rm -f "$TMP_PY" "$TMP_UNIT"' EXIT

cat >"$TMP_PY" <<'PYEOF'
#!/usr/bin/env python3
"""Transparent subscription proxy injecting dns + sniffer + compact naming + IPv6 dual-stack nodes + DIRECT-V4."""
import base64
import http.server
import os
import re
import socketserver
import subprocess
import urllib.error
import urllib.parse
import urllib.request

UPSTREAM = os.environ.get("SUB_PROXY_UPSTREAM", "http://127.0.0.1:2097")
LISTEN_HOST = os.environ.get("SUB_PROXY_LISTEN_HOST", "0.0.0.0")
LISTEN_PORT = int(os.environ.get("SUB_PROXY_LISTEN_PORT", "2096"))

INJECT_HEADER_TMPL = """tcp-concurrent: true
keep-alive-idle: 15
keep-alive-interval: 15
ipv6: {top_ipv6}
unified-delay: true
dns:
  enable: true
  ipv6: false
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  fake-ip-filter-mode: blacklist
  cache-algorithm: arc
  prefer-h3: false
  respect-rules: true
  use-hosts: true
  use-system-hosts: false
  fake-ip-filter:
    - "*.lan"
    - "*.local"
    - "*.localdomain"
    - "*.home.arpa"
    - "*.arpa"
    - "time.*.com"
    - "ntp.*.com"
    - "+.market.xiaomi.com"
    - "localhost.ptlogin2.qq.com"
    - "localhost.sec.qq.com"
    - "*.msftncsi.com"
    - "*.msftconnecttest.com"
    - "+.stun.*.*"
    - "+.stun.*.*.*"
    - "+.push.apple.com"
    - "*.mcdn.bilivideo.cn"
    - "+.ts.net"
  default-nameserver:
    - https://223.5.5.5/dns-query
    - https://1.12.12.12/dns-query
    - 223.5.5.5
    - 119.29.29.29
  proxy-server-nameserver:
    - https://223.5.5.5/dns-query
    - https://1.12.12.12/dns-query
  direct-nameserver:
    - https://223.5.5.5/dns-query
    - https://1.12.12.12/dns-query
  direct-nameserver-follow-policy: true
  nameserver:
    - https://cloudflare-dns.com/dns-query
    - https://dns.google/dns-query
  nameserver-policy:
    "geosite:cn,private":
      - https://223.5.5.5/dns-query
      - https://1.12.12.12/dns-query
  fallback: []
hosts:
  cloudflare-dns.com: [1.1.1.1, 1.0.0.1]
  dns.google: [8.8.8.8, 8.8.4.4]
  dns.alidns.com: [223.5.5.5, 223.6.6.6]
  doh.pub: [1.12.12.12, 120.53.53.53]
sniffer:
  enable: true
  force-dns-mapping: true
  parse-pure-ip: true
  override-destination: false
  sniff:
    HTTP:
      ports: [80, 8080-8880]
      override-destination: true
    TLS:
      ports: [443, 8443]
    QUIC:
      ports: [443, 8443]
  skip-domain:
    - Mijia Cloud
    - +.push.apple.com
"""

STRIP_TOP_KEYS = {
    "dns",
    "hosts",
    "sniffer",
    "tcp-concurrent",
    "keep-alive-idle",
    "keep-alive-interval",
    "ipv6",
    "unified-delay",
    "global-client-fingerprint",
}

CITY_ABBR = (
    ("Los Angeles", "LA"),
    ("San Jose", "SJ"),
    ("Silicon Valley", "SV"),
    ("Hong Kong", "HK"),
    ("Singapore", "SG"),
    ("New York", "NY"),
    ("Frankfurt", "FRA"),
    ("Seattle", "SEA"),
    ("London", "LON"),
    ("Tokyo", "TYO"),
    ("Osaka", "OSA"),
    ("Seoul", "ICN"),
    ("Taipei", "TPE"),
)

YAML_MARKER_RE = re.compile(r"(?m)^proxies\s*:")
TEST_URL = "http://cp.cloudflare.com/generate_204"
AUTO_GROUP_NAME = "自动选路 (v6/v4)"


def detect_global_ipv6():
    try:
        out = subprocess.check_output(
            ["ip", "-6", "addr", "show", "scope", "global"],
            text=True,
            timeout=3,
        )
        for line in out.splitlines():
            m = re.search(r"inet6\s+([0-9a-fA-F:]+)/\d+", line)
            if m:
                addr = m.group(1)
                if not addr.lower().startswith(("fe80:", "fc", "fd", "::1")):
                    return addr
    except Exception:
        pass
    return None


GLOBAL_IPV6 = detect_global_ipv6()


def is_clash_yaml(text: str) -> bool:
    return bool(YAML_MARKER_RE.search(text))


def compact_base_name(name: str) -> str:
    s = name
    for full, abbr in CITY_ABBR:
        s = re.sub(rf"\b{re.escape(full)}\b", abbr, s)
    s = s.replace("纯直出备用", "直出").replace("直出备用", "直出")
    s = re.sub(r"\s*·\s*(?:Reality|VLESS|Hysteria2|Hy2)\b", "", s, flags=re.I)
    s = re.sub(r"\s+Pro\b", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def make_v4_name(name: str) -> str:
    base = compact_base_name(name)
    return base if re.search(r"\bIPv[46]\b", base) else f"{base} IPv4"


def make_v6_name(name: str) -> str:
    base = compact_base_name(name)
    base = re.sub(r"\s*\bIPv[46]\b", "", base).strip()
    return f"{base} IPv6"


def compact_profile_title(val: str) -> str:
    raw = val.strip()
    if raw.lower().startswith("base64:"):
        b64 = raw.split(":", 1)[1].strip()
        try:
            padded = b64 + "=" * (-len(b64) % 4)
            decoded = base64.b64decode(padded, validate=True).decode("utf-8")
            compacted = compact_base_name(decoded)
            return "base64:" + base64.b64encode(compacted.encode("utf-8")).decode("ascii")
        except Exception:
            return val
    return compact_base_name(raw)


def transform_clash_yaml(text: str, ipv6) -> str:
    lines = text.splitlines(keepends=True)

    sec_starts = {}
    sec_order = []
    for i, line in enumerate(lines):
        if line and not line[0].isspace() and not line.startswith("#") and not line.startswith("-") and ":" in line:
            key = line.split(":", 1)[0].strip()
            sec_starts[key] = i
            sec_order.append((key, i))

    if "proxies" not in sec_starts:
        return text

    def section_range(name):
        start = sec_starts[name]
        for idx, (k, _pos) in enumerate(sec_order):
            if k == name:
                end = sec_order[idx + 1][1] if idx + 1 < len(sec_order) else len(lines)
                return start, end
        return start, len(lines)

    p_start, p_end = section_range("proxies")
    p_body = "".join(lines[p_start + 1 : p_end])
    blocks = re.split(r"(?m)^(?=\s*-\s+)", p_body)
    blocks = [b for b in blocks if b.strip()]
    if not blocks:
        return text

    dual_stack = bool(ipv6) and (ipv6 not in text)
    v4_names, v6_names, renamed_blocks, v6_blocks = [], [], [], []
    name_map = {}

    for b in blocks:
        m_name = re.search(r"(?m)^(\s*(?:-\s+)?)name:\s*(.+?)\s*$", b)
        m_srv = re.search(r"(?m)^(\s*(?:-\s+)?)server:\s*(.+?)\s*$", b)
        if not m_name or not m_srv:
            renamed_blocks.append(b)
            continue
        raw_name = m_name.group(2).strip().strip('"').strip("'")
        raw_srv = m_srv.group(2).strip().strip('"').strip("'")
        if ":" in raw_srv:
            renamed_blocks.append(b)
            continue

        target_v4_name = make_v4_name(raw_name) if dual_stack else compact_base_name(raw_name)
        name_map[raw_name] = target_v4_name
        b4 = re.sub(r"(?m)^(\s*(?:-\s+)?)name:\s*.+$", lambda m: f"{m.group(1)}name: {target_v4_name}", b, count=1)
        if not b4.endswith("\n"):
            b4 += "\n"
        v4_names.append(target_v4_name)
        renamed_blocks.append(b4)

        if dual_stack:
            v6_name = make_v6_name(raw_name)
            b6 = re.sub(r"(?m)^(\s*(?:-\s+)?)name:\s*.+$", lambda m: f"{m.group(1)}name: {v6_name}", b, count=1)

            def _sub_srv(m):
                prefix = m.group(1)
                indent = " " * len(prefix)
                return f'{prefix}server: "{ipv6}"\n{indent}ip-version: ipv6'

            b6 = re.sub(r"(?m)^(\s*(?:-\s+)?)server:\s*.+$", _sub_srv, b6, count=1)
            if not b6.endswith("\n"):
                b6 += "\n"
            v6_names.append(v6_name)
            v6_blocks.append(b6)

    if not v4_names:
        return text

    edits = []

    # 1. rules: on dual-stack hosts, prepend IP-CIDR6 & route domestic/private DIRECT via DIRECT-V4
    if dual_stack and "rules" in sec_starts:
        r_start, r_end = section_range("rules")
        rule_indent = ""
        r_lines = []
        for ln in lines[r_start + 1 : r_end]:
            if not rule_indent and ln.lstrip().startswith("- "):
                rule_indent = ln[: len(ln) - len(ln.lstrip())]
            if ",DIRECT" in ln and "IP-CIDR6," not in ln:
                ln = ln.replace(",DIRECT", ",DIRECT-V4")
            r_lines.append(ln)
        v6_rule = f"{rule_indent}- IP-CIDR6,{ipv6}/128,DIRECT,no-resolve\n"
        edits.append((r_start + 1, r_end, [v6_rule] + r_lines))

    # 2. proxy-groups: update renamed members; on dual-stack hosts, order [Auto, v6, v4, ...] + url-test
    if "proxy-groups" in sec_starts:
        g_start, g_end = section_range("proxy-groups")
        g_lines = list(lines[g_start + 1 : g_end])
        grp_indent = "  "
        item_indent = "      "
        group_idx = -1
        in_members = False
        first_member_idx = None
        member_end_idx = None
        for idx, ln in enumerate(g_lines):
            stripped = ln.strip()
            if not stripped or stripped.startswith("#"):
                continue
            lead = len(ln) - len(ln.lstrip())
            if ln.lstrip().startswith("- name:"):
                group_idx += 1
                in_members = False
                if group_idx == 0:
                    grp_indent = ln[:lead]
            elif group_idx >= 0 and stripped == "proxies:":
                in_members = True
            elif in_members:
                if ln.lstrip().startswith("- "):
                    if group_idx == 0:
                        if first_member_idx is None:
                            first_member_idx = idx
                        item_indent = ln[:lead]
                        member_end_idx = idx + 1
                    else:
                        raw = ln.lstrip()[2:].strip().strip('"').strip("'")
                        mapped = name_map.get(raw)
                        if mapped:
                            g_lines[idx] = f"{ln[:lead]}- {mapped}\n"
                else:
                    in_members = False

        if first_member_idx is not None and member_end_idx is not None:
            if dual_stack and v6_names:
                ordered = [AUTO_GROUP_NAME]
                for v6n, v4n in zip(v6_names, v4_names):
                    ordered.extend([v6n, v4n])
                g_lines[first_member_idx:member_end_idx] = [f"{item_indent}- {n}\n" for n in ordered]
            else:
                updated = []
                for ln in g_lines[first_member_idx:member_end_idx]:
                    raw = ln.lstrip()[2:].strip().strip('"').strip("'")
                    mapped = name_map.get(raw, raw)
                    updated.append(f"{item_indent}- {mapped}\n")
                g_lines[first_member_idx:member_end_idx] = updated

        if dual_stack and v6_names:
            fi = grp_indent + "  "
            mi = fi + "  "
            auto_group = [
                f"{grp_indent}- name: {AUTO_GROUP_NAME}\n",
                f"{fi}type: url-test\n",
                f"{fi}url: {TEST_URL}\n",
                f"{fi}interval: 60\n",
                f"{fi}tolerance: 8\n",
                f"{fi}proxies:\n",
                f"{mi}- {v6_names[0]}\n",
                f"{mi}- {v4_names[0]}\n",
            ]
            g_lines.extend(auto_group)
        edits.append((g_start + 1, g_end, g_lines))

    # 3. proxies: replace with renamed (+ interleaved v6 + DIRECT-V4 on dual-stack hosts)
    first_line = blocks[0].splitlines()[0]
    p_indent = first_line[: len(first_line) - len(first_line.lstrip())]
    f_indent = p_indent + "  "
    all_blocks = []
    if dual_stack and v6_blocks:
        for b6, b4 in zip(v6_blocks, renamed_blocks):
            all_blocks.extend([b6, b4])
        if len(renamed_blocks) > len(v6_blocks):
            all_blocks.extend(renamed_blocks[len(v6_blocks) :])
        if "name: DIRECT-V4" not in text:
            all_blocks.append(f"{p_indent}- name: DIRECT-V4\n{f_indent}type: direct\n{f_indent}ip-version: ipv4\n")
    else:
        all_blocks = renamed_blocks
    edits.append((p_start + 1, p_end, all_blocks))

    edits.sort(key=lambda x: x[0], reverse=True)
    for start, end, repl in edits:
        lines[start:end] = repl

    return "".join(lines)


def transform_vless_links(raw: bytes, ipv6) -> bytes:
    try:
        text = raw.decode("ascii").strip()
        padded = text + "=" * (-len(text) % 4)
        decoded = base64.b64decode(padded, validate=True).decode("utf-8")
    except Exception:
        return raw
    src_lines = [l.strip() for l in decoded.splitlines() if l.strip()]
    if not src_lines or not any(l.startswith("vless://") for l in src_lines):
        return raw

    dual_stack = bool(ipv6) and (f"[{ipv6}]" not in decoded)
    out_lines = []
    for l in src_lines:
        if not l.startswith("vless://"):
            out_lines.append(l)
            continue
        parsed = urllib.parse.urlsplit(l)
        frag = urllib.parse.unquote(parsed.fragment)
        if not parsed.hostname or ":" in parsed.hostname:
            out_lines.append(l)
            continue

        if dual_stack:
            userinfo = parsed.username or ""
            if parsed.password:
                userinfo += f":{parsed.password}"
            netloc_v6 = f"{userinfo}@[{ipv6}]" if userinfo else f"[{ipv6}]"
            if parsed.port:
                netloc_v6 += f":{parsed.port}"
            f6 = urllib.parse.quote(make_v6_name(frag) if frag else "IPv6")
            f4 = urllib.parse.quote(make_v4_name(frag) if frag else "IPv4")
            out_lines.append(urllib.parse.urlunsplit((parsed.scheme, netloc_v6, parsed.path, parsed.query, f6)))
            out_lines.append(urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, parsed.query, f4)))
        else:
            fc = urllib.parse.quote(compact_base_name(frag)) if frag else ""
            out_lines.append(urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, parsed.query, fc)))

    return base64.b64encode(("\n".join(out_lines) + "\n").encode("utf-8"))


def inject_group_test_url(text: str) -> str:
    lines = text.splitlines(keepends=True)
    out = []
    in_groups = False
    group_list_indent = None
    group_field_indent = "  "
    group_has_url = False
    pending_type_idx = None

    def flush_group():
        nonlocal pending_type_idx, group_has_url
        if pending_type_idx is not None and not group_has_url:
            out.insert(pending_type_idx + 1, f"{group_field_indent}url: {TEST_URL}\n")
        pending_type_idx = None
        group_has_url = False

    for line in lines:
        stripped = line.strip()
        is_top = bool(line) and not line[0].isspace() and not line.startswith("#") and not line.startswith("-") and ":" in line
        if is_top:
            if in_groups:
                flush_group()
            in_groups = stripped.startswith("proxy-groups:")
            group_list_indent = None
            out.append(line)
            continue
        if in_groups and stripped and not stripped.startswith("#"):
            lead = len(line) - len(line.lstrip())
            if line.lstrip().startswith("- ") and (group_list_indent is None or lead == group_list_indent):
                flush_group()
                group_list_indent = lead
                group_field_indent = " " * (lead + 2)
                if "url:" in stripped:
                    group_has_url = True
            elif group_list_indent is not None and lead == group_list_indent + 2:
                if stripped.startswith("url:"):
                    group_has_url = True
                elif stripped.startswith("type:"):
                    pending_type_idx = len(out)
        out.append(line)
    if in_groups:
        flush_group()
    return "".join(out)


def inject_dns_sniffer(text: str) -> str:
    lines = text.splitlines(keepends=True)
    out = []
    skip = False
    for line in lines:
        if line and not line[0].isspace() and not line.startswith("#") and ":" in line:
            key = line.split(":", 1)[0].strip()
            skip = key in STRIP_TOP_KEYS
        if not skip:
            out.append(line)
    body = "".join(out)
    try:
        body = transform_clash_yaml(body, GLOBAL_IPV6)
    except Exception:
        pass
    header = INJECT_HEADER_TMPL.format(top_ipv6="true" if GLOBAL_IPV6 else "false")
    return header + inject_group_test_url(body)


class ProxyHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 15

    def log_message(self, format, *args):
        pass

    def _proxy(self, method: str):
        url = UPSTREAM + self.path
        headers = {}
        for k in ("User-Agent", "Accept", "Accept-Language", "X-Forwarded-For"):
            v = self.headers.get(k)
            if v:
                headers[k] = v
        req = urllib.request.Request(url, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                status = resp.status
                raw = resp.read()
                resp_headers = list(resp.getheaders())
        except urllib.error.HTTPError as e:
            status = e.code
            raw = e.read()
            resp_headers = list(e.headers.items())
        except Exception as e:
            body = f"upstream error: {e}\n".encode()
            self.send_response(502)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Connection", "close")
            self.end_headers()
            if method != "HEAD":
                self.wfile.write(body)
            return

        if status == 200 and raw:
            try:
                text = raw.decode("utf-8")
                if is_clash_yaml(text):
                    raw = inject_dns_sniffer(text).encode("utf-8")
                else:
                    raw = transform_vless_links(raw, GLOBAL_IPV6)
            except UnicodeDecodeError:
                pass

        self.send_response(status)
        for k, v in resp_headers:
            kl = k.lower()
            if kl in ("content-length", "transfer-encoding", "connection"):
                continue
            if kl == "profile-title":
                v = compact_profile_title(v)
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Connection", "close")
        self.end_headers()
        if method != "HEAD":
            self.wfile.write(raw)

    def do_GET(self):
        self._proxy("GET")

    def do_HEAD(self):
        self._proxy("HEAD")


class ThreadedServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 64


if __name__ == "__main__":
    server = ThreadedServer((LISTEN_HOST, LISTEN_PORT), ProxyHandler)
    server.serve_forever()
PYEOF

python3 -m py_compile "$TMP_PY"
chmod 0755 "$TMP_PY"
if [ -f "$TARGET" ] && [ ! -f "${TARGET}.clearpath.bak" ]; then
  cp -p "$TARGET" "${TARGET}.clearpath.bak"
fi
mv -f "$TMP_PY" "$TARGET"
TMP_PY=""

cat >"$TMP_UNIT" <<UNITEOF
[Unit]
Description=Transparent subscription proxy (:${LISTEN_PORT} -> ${UPSTREAM}) injecting dns, sniffer, compact names, and IPv6 dual-stack nodes
After=network-online.target x-ui.service
Wants=network-online.target

[Service]
Type=simple
Environment=SUB_PROXY_LISTEN_HOST=${LISTEN_HOST}
Environment=SUB_PROXY_LISTEN_PORT=${LISTEN_PORT}
Environment=SUB_PROXY_UPSTREAM=${UPSTREAM}
ExecStart=/usr/bin/python3 ${TARGET}
Restart=always
RestartSec=2
MemoryMax=64M
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK

[Install]
WantedBy=multi-user.target
UNITEOF

chmod 0644 "$TMP_UNIT"
mv -f "$TMP_UNIT" "$UNIT"
TMP_UNIT=""

systemctl daemon-reload
systemctl enable --now vps-sub-dns-proxy.service
systemctl restart vps-sub-dns-proxy.service
systemctl is-active vps-sub-dns-proxy.service
