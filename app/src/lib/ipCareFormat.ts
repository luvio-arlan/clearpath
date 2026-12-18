const NET: Record<string, string> = {
  isp: "运营商 (ISP)",
  hosting: "数据中心机房",
  business: "商业网络",
  education: "教育网",
  government: "政务网",
  banking: "金融网络",
};
const REPL: ReadonlyArray<[RegExp, string]> = [
  [/^is_tor=true$/i, "情报库将其标记为 Tor 出口节点"],
  [/^is_abuser=true$/i, "情报库记录该地址存在历史滥用行为"],
  [/^risk_score=(\d+(?:\.\d+)?%?)$/i, "综合风险分 $1"],
  [/^Fraud Score\s+(\d+\/\d+)$/i, "IPQS 欺诈分 $1"],
  [/双\s*ISP=Some\(true\)/g, "双 ISP 原生段"],
  [/双\s*ISP=Some\(false\)/g, "非双 ISP"],
  [/双\s*ISP=None/g, "ISP 属性未细分"],
  [/Google=ok\b/g, "Google 区域正常"],
  [/Google=cn_locked\b/g, "Google 判定 CN"],
  [/Google=drifted\b/g, "Google 区域漂移"],
  [/Google=\w+/g, "Google 未核验"],
];

/** 兼容旧版缓存报告里的英文键值（如 asn_type=-, company_type=-），统一转为可读中文判定依据。 */
export function humanizeFindingEvidence(raw: string, code?: string): string {
  let t = raw.trim();
  if (!t) return "";
  const isp = t.match(/^asn_type=([^,]+),\s*company_type=(.+)$/i);
  if (isp) {
    const pick = (v: string | undefined, k: string) => {
      const s = (v ?? "").trim();
      return s && s !== "-" ? `${k}：${NET[s.toLowerCase()] ?? s}` : "";
    };
    const parts = [pick(isp[1], "ASN 归属"), pick(isp[2], "机构属性")].filter(Boolean);
    return parts.join(" · ") || (code === "non_dual_isp" ? "ASN 与机构归属未同时标记为运营商 (ISP)" : "情报库将其判定为机房数据中心段，未返回细分运营商字段");
  }
  const pv = t.match(/^is_proxy=([^,]+),\s*is_vpn=(.+)$/i);
  if (pv) {
    const p = /true/i.test(pv[1] ?? "");
    const v = /true/i.test(pv[2] ?? "");
    return `情报库${p && v ? "同时标记为代理与 VPN " : p ? "标记为代理" : "标记为 VPN "}出口`;
  }
  for (const [re, sub] of REPL) t = t.replace(re, sub);
  return t;
}
