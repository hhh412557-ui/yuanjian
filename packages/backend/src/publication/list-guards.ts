// 无关键词的公开列表里，同一来源同一天的批量常规漏洞不能把版面占满：微软 MSRC 一天发几十条
// Chromium/Edge 常规 CVE，7 天列表 30 条里能占 28 条，把真正重要的风险挤掉。这里按「来源 + 北京
// 日期」给这一类条目设一个单次响应的上限，超出的折叠起来并如实回报折叠了几条；高分和「在野利用」
// 的条目优先保留（见 planRoutineBatches 的排序）。
import { beijingDate } from "@yuanjian/contracts/time";

/** 会被批量发帖刷屏的分类。目前只有漏洞：常规 CVE 公告按天成批发布。 */
export const ROUTINE_BATCH_CATEGORIES: readonly string[] = ["vulnerability"];
/** 单次响应里，同一来源同一天最多保留几条这类常规条目。 */
export const ROUTINE_BATCH_LIMIT = 6;

export interface RoutineBatchRow {
  id: string;
  category: string | null;
  source_id: string;
  /** 条目在列表里的时间（timeline_at / sort_at），用来取北京日期。 */
  at: Date;
  score: number | null;
  /** 标题与摘要：用来认出「在野利用」这类必须保留的条目。 */
  text: string;
}

/** 已经被公开报道为在野利用的条目不能因为限额被折叠。 */
const EXPLOITED = /在野利用|已遭利用|已被利用|已发现利用|已被攻击者利用|actively exploited|exploited in the wild|cisa kev|\bkev\b/i;

/** 条目的限额键：同一来源、同一北京日期。分类不在范围内返回 null（不受限额约束）。 */
export function routineBatchKey(row: RoutineBatchRow): string | null {
  if (!row.category || !ROUTINE_BATCH_CATEGORIES.includes(row.category)) return null;
  return `${row.source_id}|${beijingDate(row.at)}`;
}

/**
 * 每批条目是否保留。`budget` 是一次响应里已经用掉的额度（分页取多批时带来带去），
 * 返回新的额度表，不改动传入的那份。
 *
 * 超额的组按「在野利用 → 高分 → 列表顺序」挑出保留的几条；没被挑中的一律折叠，不参与排序。
 */
export function planRoutineBatches<T extends RoutineBatchRow>(
  rows: readonly T[],
  budget: ReadonlyMap<string, number> = new Map(),
  limit: number = ROUTINE_BATCH_LIMIT,
): { keep: boolean[]; budget: Map<string, number> } {
  const keep = rows.map(() => true);
  const next = new Map(budget);
  const groups = new Map<string, number[]>();
  rows.forEach((row, index) => {
    const key = routineBatchKey(row);
    if (!key) return;
    const list = groups.get(key);
    if (list) list.push(index);
    else groups.set(key, [index]);
  });
  const rank = (index: number) => {
    const row = rows[index]!;
    return [EXPLOITED.test(row.text) ? 1 : 0, row.score ?? -1] as const;
  };
  for (const [key, indexes] of groups) {
    const used = next.get(key) ?? 0;
    const room = Math.max(0, limit - used);
    if (indexes.length <= room) {
      next.set(key, used + indexes.length);
      continue;
    }
    // 先按「值得留」的顺序挑，挑剩的折叠；保留的条目仍按原列表顺序出现。
    const chosen = new Set([...indexes]
      .sort((a, b) => {
        const [exploitedA, scoreA] = rank(a);
        const [exploitedB, scoreB] = rank(b);
        return exploitedB - exploitedA || scoreB - scoreA || a - b;
      })
      .slice(0, room));
    for (const index of indexes) if (!chosen.has(index)) keep[index] = false;
    next.set(key, used + chosen.size);
  }
  return { keep, budget: next };
}
