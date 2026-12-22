// Only keep timestamps and connection generation numbers. Never persist raw logs.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

const predicate = `(process == "kernel" AND (eventMessage CONTAINS "DNSFailureRecovery-Reassoc"
 OR (eventMessage CONTAINS "tcp_connection_summary" AND eventMessage CONTAINS "mihomo" AND eventMessage CONTAINS "RST in/out: 1/0")))
 OR (process == "symptomsd" AND eventMessage CONTAINS "recvd wifi dns symptom, all out")`;

const time = (value) => Date.parse(value.replace(" ", "T"));

export async function timeline(lines, device) {
  const resets = new Map();
  const recoveries = new Set();
  const outages = [];
  let header;
  for await (const line of lines) {
    if (/^\d{4}-\d\d-\d\d /.test(line)) {
      const stamp = line.slice(0, 23);
      header = null;
      if (!Number.isFinite(time(stamp))) continue;
      if (line.includes("DNSFailureRecovery-Reassoc")) recoveries.add(stamp);
      if (line.includes("recvd wifi dns symptom, all out")) outages.push(stamp);
      if (line.includes("tcp_connection_summary") && line.includes(`interface: ${device} `)) header = stamp;
    }
    if (!header) continue;
    const match = line.match(/so_gencnt: (\d+) t_state: ESTABLISHED process: (?:verge-)?mihomo:\d+ .*RST in\/out: 1\/0\b/);
    if (match) resets.set(match[1], time(header));
  }
  return [...recoveries].map((recovery) => {
    const t = time(recovery);
    const outage = outages.findLast((s) => time(s) <= t && t - time(s) <= 30_000) ?? null;
    let before = 0;
    let after = 0;
    for (const end of resets.values()) {
      if (end < t && end > t - 15_000) before++;
      if (end > t && end < t + 15_000) after++;
    }
    return { recovery, outage, before, after };
  });
}

async function main() {
  if (process.platform !== "darwin") throw new Error("仅支持 macOS");
  const hours = process.argv[2] ?? "1";
  if (!/^([1-9]|1\d|2[0-4])$/.test(hours)) throw new Error("请输入 1 到 24 的整数小时数");
  const ports = execFileSync("/usr/sbin/networksetup", ["-listallhardwareports"], { encoding: "utf8" });
  const device = ports.match(/Hardware Port: (?:Wi-Fi|AirPort)\s+Device: (en\d+)/)?.[1];
  if (!device) throw new Error("未识别 Wi-Fi 网卡");
  const child = spawn("/usr/bin/log", ["show", "--style", "compact", "--last", `${hours}h`, "--predicate", predicate], { stdio: ["ignore", "pipe", "ignore"] });
  const done = once(child, "close");
  const [rows, [code]] = await Promise.all([timeline(createInterface({ input: child.stdout }), device), done]);
  if (code !== 0) throw new Error("读取系统日志失败，请检查权限");
  if (!rows.length) console.log("本时段未见 DNS 故障触发的 Wi-Fi 重新关联记录。系统日志可能不完整。");
  else {
    console.log("DNS 无响应（前 30 秒内）   Wi-Fi 重新关联           入站重置（前 15 秒 → 后 15 秒）");
    for (const r of rows) console.log((r.outage ?? "未见记录").padEnd(24), r.recovery, " ", r.before, "→", r.after);
    console.log("只统计物理 Wi-Fi 上内核记录的代理连接，包含不同应用。时间相关性不能单独确定重置来源。");
  }
}

if (import.meta.main)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
