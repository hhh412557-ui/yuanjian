import type { SecurityContext } from "@yuanjian/contracts/reports";
import type { AiDailyCandidate } from "./daily-scope.ts";
const SECURITY_CATEGORIES = new Set(["vulnerability", "threat-intel", "security-advisory"]);
const SECURITY_TERMS = /网络安全|安全研究|安全工具|信息安全|数据安全|漏洞|补丁|勒索|恶意软件|数据泄露|攻击事件|提示注入|渗透测试|入侵检测|网络攻击|供应链攻击|零日|\b(?:CVE-\d{4}-\d+|cybersecurity|ransomware|malware|phishing|zero.day|data breach|vulnerabilit\w*|prompt injection)\b/iu;
export function isSecurityDailyCandidate(item: AiDailyCandidate): boolean {
  return SECURITY_CATEGORIES.has(item.category ?? "") || SECURITY_TERMS.test(`${item.title}\n${item.summary ?? ""}\n${item.tags.join(" ")}`);
}
export function traceableSource(url: string): boolean {
  try { const u = new URL(url); return ["http:", "https:"].includes(u.protocol) && !!u.hostname; } catch { return false; }
}
/** Status is a quoted source claim, never an inferred verification or an invented remedy. */
export function securityContext(item: { title: string; summary: string | null; sourceUrl: string; sourceText?: string | null }): SecurityContext {
  const sentences = (item.sourceText ?? "").split(/(?<=[。！？!?])|(?<=\.)\s+(?=[A-Z])|\n+/).map(s => s.trim()).filter(Boolean);
  const pick = (pattern: RegExp) => {
    const sentence = sentences.find(s => pattern.test(s) && !/尚未|未发现|未被|并未|未曾|不曾|未见|没有证据|暂无证据|未确认|尚无|not (?:yet )?(?:known|confirmed|observed)|not (?:being )?actively|not (?:been )?exploited|no (?:evidence|known)|could|may be|可能|或将|预计/iu.test(s));
    if (!sentence) return undefined;
    const at = sentence.search(pattern);
    const start = Math.max(0, at - 60);
    return `${start ? "…" : ""}${sentence.slice(start, start + 240)}${sentence.length > start + 240 ? "…" : ""}`;
  };
  const exploitation = pick(/已(?:遭|被|经)?(?:广泛)?(?:利用|攻击)|在野利用|actively exploited|exploited in the wild|exploited (?:this|the) vulnerability as a zero.day|known exploited/iu);
  const patch = pick(/(?:已(?:经)?(?:发布|提供).{0,20}(?:补丁|修复)|补丁已|修复版本已|已修复.{0,20}漏洞|patch(?:es)? (?:is |are |now )?(?:available|released)|has released[^。！？]*?(?:patch|fix))/iu);
  const signals = [
    ...(exploitation ? [{ label: "来源报告已被利用", evidence: exploitation.slice(0, 260), sourceUrl: item.sourceUrl }] : []),
    ...(patch ? [{ label: "来源报告修复进展", evidence: patch.slice(0, 260), sourceUrl: item.sourceUrl }] : []),
  ];
  return { signals, action: exploitation ? "优先核对原文中的受影响产品、版本及资产暴露情况，再按官方指引处置。" : "核对原文中的适用范围与后续进展；涉及自身资产时再评估处置。" };
}
/** Explicit exploitation outranks routine announcements; remaining ties use the existing editorial rank. */
export function securityPriority(context: SecurityContext, category: string | null): number {
  if (context.signals.some(s => s.label === "来源报告已被利用")) return 3;
  if (category === "threat-intel") return 2;
  if (category === "vulnerability" || category === "security-advisory") return 1;
  return 0;
}

export const SECURITY_SECTION_ORDER = ["漏洞与补丁", "攻击事件与威胁情报", "政策与合规", "安全研究与工具", "产品与行业动态"] as const;
export function securitySectionOf(category: string | null): string {
  return category === "vulnerability" ? SECURITY_SECTION_ORDER[0] : category === "threat-intel" ? SECURITY_SECTION_ORDER[1] : category === "security-advisory" ? SECURITY_SECTION_ORDER[2] : category === "research" || category === "practice" || category === "paper" || category === "tip" ? SECURITY_SECTION_ORDER[3] : SECURITY_SECTION_ORDER[4];
}
