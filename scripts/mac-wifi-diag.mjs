// 白名单提取聚合数值，原始命令行、地址、SSID 和 BSSID 都不进入报告。
import { spawnSync } from "node:child_process";
import { isIPv4 } from "node:net";

function read(program, args, timeout = 8000) {
  const result = spawnSync(program, args, {
    env: { ...process.env, LC_ALL: "C" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout,
    killSignal: "SIGKILL",
  });
  return result.error || (result.status !== 0 && program !== "/sbin/ping") ? "" : (result.stdout ?? "");
}

const valid = (v) => Number.isFinite(v) && v > 0;
const rate = (v) => (valid(v) ? `${Math.round(v / 100_000) / 10} Mbps` : "未测得");

function quality(text, device) {
  const unavailable = "负载测试未测得有效数据";
  try {
    const result = JSON.parse(text);
    if (result.interface_name && result.interface_name !== device) return unavailable;
    const candidates = [result.dl_responsiveness, result.ul_responsiveness].filter(valid);
    const rpm = valid(result.responsiveness) ? result.responsiveness : Math.min(...candidates);
    return `下行 ${rate(result.dl_throughput)} · 上行 ${rate(result.ul_throughput)} · 负载响应 ${valid(rpm) ? `${Math.round(rpm)} RPM` : "未测得"}`;
  } catch {
    return unavailable;
  }
}

export function diagnose(run, measure = false) {
  const ports = run("/usr/sbin/networksetup", ["-listallhardwareports"]);
  const device = ports.match(/^Hardware Port: (?:Wi-Fi|AirPort)\s+Device: (en\d+)\s*$/m)?.[1];
  if (!device) return "未识别 Wi-Fi 接口，已跳过测量。";
  const raw = run("/usr/sbin/system_profiler", ["SPAirPortDataType"], 15_000);
  const current = raw.split("Current Network Information:")[1]?.split("Other Local Wi-Fi Networks:")[0] ?? "";
  const channel = current.match(/^\s*Channel:\s*(\d+)\s*\(([\d.]+GHz)(?:,\s*(\d+)MHz)?\)/m);
  const signal = current.match(/^\s*Signal \/ Noise:\s*(-?\d+) dBm\s*\/\s*(-?\d+) dBm/m);
  if (!channel) return `${device} · 未测得当前 Wi-Fi 信道，已跳过测量。`;
  const lines = [
    `${device} · 信道 ${channel[1]} · ${channel[2]}${channel[3] ? ` · ${channel[3]} MHz` : ""}`,
    signal ? `RSSI ${signal[1]} dBm · SNR ${Number(signal[1]) - Number(signal[2])} dB` : "信号未测得",
  ];
  if (measure) {
    const gateway = run("/usr/sbin/ipconfig", ["getoption", device, "router"]).trim();
    const ping = isIPv4(gateway) ? run("/sbin/ping", ["-b", device, "-n", "-c", "10", "-i", "0.2", "-W", "1000", gateway], 12_000) : "";
    const counts = ping.match(/^(\d+) packets transmitted,\s*(\d+) packets received/m);
    const delay = ping.match(/round-trip [\w/]+\s*=\s*[\d.]+\/([\d.]+)\//)?.[1];
    lines.push(counts ? `网关响应 ${counts[2]}/${counts[1]} · 均值 ${delay ? `${delay} ms` : "未测得"}` : "网关响应未测得");
    lines.push(quality(run("/usr/bin/networkQuality", ["-I", device, "-s", "-c"], 60_000), device));
  }
  return lines.join("\n");
}

if (import.meta.main) {
  if (process.platform !== "darwin" || !["--quick", "--measure"].includes(process.argv[2])) {
    console.error("请在 macOS 上通过 mac-wifi-diag.sh 运行诊断。");
    process.exitCode = 2;
  } else {
    console.log(diagnose(read, process.argv[2] === "--measure"));
  }
}
