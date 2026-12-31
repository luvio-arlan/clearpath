import assert from "node:assert/strict";
import test from "node:test";
import { diagnose } from "./mac-wifi-diag.mjs";

const wifi = `Hardware Port: Wi-Fi
Device: en7
Ethernet Address: private-mac`;
const report = `    Current Network Information:
      private-network:
       Channel: 52 (5GHz, 80MHz)
       Signal / Noise: -50 dBm / -91 dBm
       Transmit Rate: 420
    Other Local Wi-Fi Networks:
      PRIVATE:
       Channel: 157 (5GHz, 80MHz)`;

test("quick Wi-Fi diagnostics do not initiate probes or expose raw network data", () => {
  const calls = [];
  const info = diagnose((name) => {
    calls.push(name);
    return name.endsWith("networksetup") ? wifi : report;
  });
  assert.equal(calls.length, 2);
  assert.match(info, /en7.*52.*5GHz.*80 MHz/);
  assert.match(info, /SNR 41 dB/);
  assert.doesNotMatch(info, /private|157|mac:/i);
});

test("measurement uses only the detected Wi-Fi interface and redacts the endpoint", () => {
  const calls = [];
  const info = diagnose((name, args) => {
    calls.push([name, args]);
    if (name.endsWith("networksetup")) return wifi;
    if (name.endsWith("system_profiler")) return report;
    if (name.endsWith("ipconfig")) return "192.0.2.1";
    if (name.endsWith("ping")) return "PRIVATE\n10 packets transmitted, 9 packets received, 10.0% packet loss\nround-trip min/avg/max/stddev = 1/2/3/4 ms";
    return '{"interface_name":"en7","dl_throughput":52000000,"ul_throughput":-1,"ul_responsiveness":500,"dl_responsiveness":400,"test_endpoint":"PRIVATE"}';
  }, true);
  assert.ok(calls.find(([name]) => name.endsWith("ping"))[1].includes("en7"));
  assert.deepEqual(calls.at(-1)[1], ["-I", "en7", "-s", "-c"]);
  assert.match(info, /9\/10.*2 ms/);
  assert.match(info, /52 Mbps.*未测得.*400 RPM/);
  assert.doesNotMatch(info, /192\.0\.2\.1|PRIVATE|-1 Mbps/);
});

test("missing interface and invalid results do not silently downgrade to a different network", () => {
  const calls = [];
  assert.match(
    diagnose((name) => {
      calls.push(name);
      return "no Wi-Fi adapter";
    }, true),
    /未识别/,
  );
  assert.equal(calls.length, 1);
  for (const payload of ["", "PRIVATE", '{"interface_name":"utun1","responsiveness":100}', "{}", '{"error":"PRIVATE"}']) {
    const info = diagnose((name) => {
      if (name.endsWith("networksetup")) return wifi;
      if (name.endsWith("system_profiler")) return report;
      return payload;
    }, true);
    assert.match(info, /未测得/);
    assert.doesNotMatch(info, /PRIVATE|100 RPM/);
  }
});
