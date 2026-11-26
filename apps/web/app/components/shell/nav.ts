// Site navigation in one place: the desktop sidebar's sections and the phone tab bar's tabs, the engine's
// and the site's modules'.
import type { ReactNode } from "react";
import { subjectAfter, withSubject } from "@yuanjian/site";
import { monitorKeyOfTopic } from "@yuanjian/contracts/site";
import { webModules } from "../../site-modules";
import {
  IconAlert, IconBolt, IconBookmark, IconChart, IconDoc, IconEye, IconFlame, IconGrid, IconHeart, IconHistory, IconList, IconMessage, IconPlug, IconShield, IconSparkles, IconUser,
} from "../icons";

export interface NavItem {
  to: string;
  label: string;
  icon: (p: { size?: number }) => ReactNode;
  /** Match the path exactly (the home page). */
  end?: boolean;
  /** Shows the unread dot while the changelog has news. */
  changelog?: boolean;
}

const SECTIONS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: "内容",
    items: [
      { to: "/", label: "精选", icon: IconBolt, end: true },
      { to: "/my-feed", label: "我的信息流", icon: IconSparkles },
      { to: "/all", label: subjectAfter("全部", "动态"), icon: IconList },
      { to: "/hot", label: "热点榜", icon: IconFlame },
      { to: "/entities", label: "主体进展", icon: IconEye },
      { to: "/daily", label: withSubject("日报"), icon: IconDoc },
      { to: "/topics", label: "主题", icon: IconGrid },
      { to: "/starred", label: "收藏", icon: IconBookmark },
    ],
  },
  {
    title: "特色频道",
    items: [
      { to: "/topics/network-security", label: "网络安全", icon: IconShield },
      { to: "/topics/ransomware-intelligence", label: "勒索情报", icon: IconAlert },
      { to: "/topics/threat-intelligence", label: "威胁情报", icon: IconEye },
      // 关税是面向物流运输客户的重点主题，排在安全三件套之后的第一屏内，避免被侧边栏高度裁掉。
      { to: "/topics/customs-compliance", label: "关税与合规", icon: IconDoc },
      { to: "/topics/zj-digital-policy", label: "AI 与数字化", icon: IconSparkles },
      { to: "/topics/petrochemical-fiber", label: "石油化工化纤", icon: IconChart },
    ],
  },
  {
    title: "扩展",
    items: [
      { to: "/skills", label: "自研 Skill", icon: IconSparkles },
    ],
  },
  {
    title: "更多",
    items: [
      { to: "/agent", label: "Agent 接入", icon: IconPlug },
      { to: "/about", label: "关于", icon: IconHeart },
      { to: "/changelog", label: "更新日志", icon: IconHistory, changelog: true },
      { to: "/feedback", label: "反馈", icon: IconMessage },
    ],
  },
];

/**
 * The sidebar: the engine's sections with the modules' between 内容 and 更多; a module naming a section
 * that is already there adds to it.
 */
export function sidebar(): Array<{ title: string; items: NavItem[] }> {
  const [content, ...rest] = SECTIONS;
  const more = rest.pop()!;
  const sections = [content!, ...rest].map((s) => ({ ...s, items: [...s.items] }));
  for (const m of webModules()) {
    if (!m.sidebar) continue;
    const section = sections.find((s) => s.title === m.sidebar!.section);
    if (section) section.items.push(...m.sidebar.items);
    else sections.push({ title: m.sidebar.section, items: [...m.sidebar.items] });
  }
  return [...sections, more];
}

/** A sidebar entry is lit on its pages; 日报 also covers weekly and monthly reports. */
export function sidebarIsActive(item: NavItem, pathname: string): boolean {
  if (item.end) return pathname === item.to;
  if (item.to === "/daily") return /^\/(daily|security-daily|weekly|monthly)(\/|$)/.test(pathname);
  // 监控看板挂在主题频道上：停在 /monitors/<key> 时，对应主题那一行保持高亮。看板不单独占一行侧栏——
  // 特色频道已经排到首屏边缘，再加两项会把「关税与合规」挤出可视区。
  if (item.to.startsWith("/topics/")) {
    const monitor = monitorKeyOfTopic(item.to.slice("/topics/".length));
    if (monitor && (pathname === `/monitors/${monitor}` || pathname.startsWith(`/monitors/${monitor}/`))) return true;
  }
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

/**
 * The phone tab bar: 全部 lives beside 精选 as a switch, 热点 and 日报 are tabs, and "我的" at /more holds
 * 收藏, 外观, the tools and the site's own pages. Which tab a page sits under is declared by the page
 * itself (components/shell/screens.ts).
 */
export type TabKey =
  | "featured"
  | "hot"
  | "daily"
  | "me"
  // A module's tab.
  | (string & {});

export interface Tab {
  key: TabKey;
  to: string;
  label: string;
  icon: (p: { size?: number }) => ReactNode;
  changelog?: boolean;
}

const ENGINE_TABS: Tab[] = [
  { key: "featured", to: "/", label: "精选", icon: IconBolt },
  { key: "hot", to: "/hot", label: "热点", icon: IconFlame },
  { key: "daily", to: "/daily", label: "日报", icon: IconDoc },
  { key: "me", to: "/more", label: "我的", icon: IconUser, changelog: true },
];

/** The tab bar: the engine's, the modules' before 我的. */
export function tabs(): Tab[] {
  return [...ENGINE_TABS.slice(0, -1), ...webModules().flatMap((m) => m.tabs ?? []), ENGINE_TABS.at(-1)!];
}
