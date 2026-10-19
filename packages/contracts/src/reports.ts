/** Report series keep the existing AI daily key and add an independent security daily. */
export const REPORT_KINDS = ["daily", "security-daily", "weekly", "monthly"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export type DailyKind = "daily" | "security-daily";
export type DailyTopic = "ai" | "security";
export const isDailyKind = (kind: string): kind is DailyKind => kind === "daily" || kind === "security-daily";
export const dailyKind = (topic: DailyTopic): DailyKind => topic === "security" ? "security-daily" : "daily";
export const REPORT_LABELS: Record<ReportKind, string> = { daily: "AI 日报", "security-daily": "网安日报", weekly: "周报", monthly: "月报" };
export interface SecuritySignal { label: string; evidence: string; sourceUrl: string }
export interface SecurityContext { signals: SecuritySignal[]; action: string }
