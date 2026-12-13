import {
  Activity,
  Cable,
  Gauge,
  LayoutDashboard,
  ListFilter,
  Radar,
  Rss,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Users,
  Wifi,
  type LucideIcon,
} from "lucide-react";
import type { NavKey } from "../lib/workspace";

export interface NavItem {
  id: NavKey;
  label: string;
  icon: LucideIcon;
}

export const BASE_NAV: NavItem[] = [
  { id: "proxy", label: "连接概览", icon: LayoutDashboard },
  { id: "profiles", label: "我的订阅", icon: Rss },
];
export const PRO_NAV: NavItem[] = [
  { id: "rules", label: "分流规则", icon: ListFilter },
  { id: "activity", label: "连接与日志", icon: Cable },
  { id: "config", label: "代理配置", icon: SlidersHorizontal },
];
export const VPS_NAV: NavItem[] = [
  { id: "overview", label: "节点总览", icon: Gauge },
  { id: "network", label: "链路测速", icon: Activity },
  { id: "users", label: "用户订阅", icon: Users },
  { id: "ipcare", label: "IP 养护", icon: Radar },
  { id: "audit", label: "内核体检", icon: Terminal },
];
export const DIAGNOSTICS: NavItem[] = [
  { id: "wifi", label: "Wi-Fi 诊断", icon: Wifi },
  { id: "shield", label: "泄露检测", icon: ShieldCheck },
];
export const SETTINGS: NavItem = { id: "settings", label: "系统设置", icon: Settings };
export const ALL_ITEMS = [...BASE_NAV, ...PRO_NAV, ...VPS_NAV, ...DIAGNOSTICS, SETTINGS];
