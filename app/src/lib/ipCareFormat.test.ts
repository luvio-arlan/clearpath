import test from "node:test";
import assert from "node:assert/strict";
import { humanizeFindingEvidence } from "./ipCareFormat.ts";

test("humanizeFindingEvidence translates legacy raw key=value strings into readable Chinese", () => {
  assert.equal(humanizeFindingEvidence("asn_type=-, company_type=-", "datacenter_ip"), "情报库将其判定为机房数据中心段，未返回细分运营商字段");
  assert.equal(humanizeFindingEvidence("asn_type=-, company_type=-", "non_dual_isp"), "ASN 与机构归属未同时标记为运营商 (ISP)");
  assert.equal(humanizeFindingEvidence("asn_type=hosting, company_type=business"), "ASN 归属：数据中心机房 · 机构属性：商业网络");
  assert.equal(humanizeFindingEvidence("is_proxy=Some(true), is_vpn=Some(false)"), "情报库标记为代理出口");
  assert.equal(humanizeFindingEvidence("is_proxy=Some(true), is_vpn=Some(true)"), "情报库同时标记为代理与 VPN 出口");
  assert.equal(humanizeFindingEvidence("is_tor=true"), "情报库将其标记为 Tor 出口节点");
  assert.equal(humanizeFindingEvidence("risk_score=42%"), "综合风险分 42%");
  assert.equal(humanizeFindingEvidence("Fraud Score 78/100"), "IPQS 欺诈分 78/100");
  assert.equal(humanizeFindingEvidence("双 ISP=Some(true) · DNSBL 零命中 (0/5) · Google=ok"), "双 ISP 原生段 · DNSBL 零命中 (0/5) · Google 区域正常");
  assert.equal(humanizeFindingEvidence("命中 1 项：Spamhaus ZEN"), "命中 1 项：Spamhaus ZEN");
});
