import {
  Activity,
  Cable,
  Gauge,
  LayoutDashboard,
  ListFilter,
  Radar,
  Rss,
  Settings,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Wifi,
  type LucideIcon,
} from "lucide-react";
import type { NavKey } from "../lib/workspace";

export interface NavItem {
  id: NavKey;
  label: string;
  icon: LucideIcon;
}

export const PROXY_NAV: NavItem[] = [
  { id: "proxy", label: "连接概览", icon: LayoutDashboard },
  { id: "profiles", label: "我的订阅", icon: Rss },
  { id: "rules", label: "分流规则", icon: ListFilter },
  { id: "activity", label: "连接与日志", icon: Cable },
  { id: "config", label: "代理配置", icon: SlidersHorizontal },
];
export const VPS_NAV: NavItem[] = [
  { id: "overview", label: "节点总览", icon: Gauge },
  { id: "users", label: "订阅分发", icon: Share2 },
  { id: "network", label: "链路测速", icon: Activity },
  { id: "ipcare", label: "IP 养护", icon: Radar },
  { id: "audit", label: "内核体检", icon: Terminal },
];
export const DIAGNOSTICS: NavItem[] = [
  { id: "shield", label: "泄露检测", icon: ShieldCheck },
  { id: "wifi", label: "Wi-Fi 诊断", icon: Wifi },
];
export const SETTINGS: NavItem = { id: "settings", label: "系统设置", icon: Settings };
export const ALL_ITEMS = [...PROXY_NAV, ...VPS_NAV, ...DIAGNOSTICS, SETTINGS];
