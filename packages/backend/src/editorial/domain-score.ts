// 专用评分写回 analyses（V3 §1.3）：五轴、业务分、回执与输出一次写完。
//
// 为什么必须是同一条 UPDATE：勒索档还要顺带补上「勒索情报」标签（勒索板块按标签列条目，
// 见 publication/topics.ts 的 listed 主题）。分成两条语句时，第二条报错会留下「业务分写了、
// 板块却进不去」的半完成状态——而那正是这次回填要修的问题本身。
//
// 为什么是 `array_append(tags, ${RANSOMWARE_TAG}::text)` 而不是 `tags || ${RANSOMWARE_TAG}`：
// `||` 在 PostgreSQL 里对 (text[], unknown) 会解析成 `anyarray || anyarray`，把参数当数组字面量
// 读，中文一进来就是 `malformed array literal: "勒索情报"`。显式 `::text` 把第二个参数钉成数组
// 元素，语义才与「追加一个标签」一致。
import type { ScoringProfileKey } from "@yuanjian/industry/scoring-profiles";
import { sql, type Db } from "../db.ts";
import { RANSOMWARE_TAG } from "./scoring-route.ts";

export interface DomainScoreWrite {
  profile: ScoringProfileKey;
  /** 五轴分（0–10 的整数），由后端的权重表复算，不照抄模型自算值。 */
  axes: Record<string, number>;
  score: number;
  /** 这一次评分花掉的回执，与原有的一起记账。 */
  receiptIds: number[];
  /** analyses.output 的整份新值：调用方已经把诊断信息合并进去。 */
  output: Record<string, unknown>;
}

/**
 * 把一次专用评分写回那一条分析。勒索档额外保证标签在：已经有就不重复追加，
 * 所以同一篇回填两次也只有一条「勒索情报」。
 */
export async function storeDomainScore(analysisId: number, write: DomainScoreWrite, db: Db = sql): Promise<void> {
  await db`
    UPDATE analyses SET
      score_profile = ${write.profile},
      score_axes = ${db.json(write.axes as never)},
      domain_score = ${write.score},
      receipt_ids = ${write.receiptIds},
      output = ${db.json(write.output as never)},
      tags = CASE
        WHEN ${write.profile === "ransomware-monitor"} AND NOT (${RANSOMWARE_TAG}::text = ANY(tags))
        THEN array_append(tags, ${RANSOMWARE_TAG}::text)
        ELSE tags
      END
    WHERE id = ${analysisId}`;
}
