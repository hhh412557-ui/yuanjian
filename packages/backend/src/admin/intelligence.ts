import { z } from "zod";
import type { AdminIntelligence, BeforeJson } from "@yuanjian/contracts/admin";
import { CATEGORY_KEYS } from "@yuanjian/contracts/taxonomy";
import { sql } from "../db.ts";

const Filters = z.object({
  q: z.string().trim().max(300).default(""),
  window: z.enum(["24h", "7d", "30d", "all"]).default("7d"),
  category: z.string().refine(v => !v || (CATEGORY_KEYS as readonly string[]).includes(v), "分类无效").default(""),
  source: z.string().max(200).default(""),
  state: z.enum(["all", "selected", "unselected", "manual", "withdrawn", "failed"]).default("all"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});

/** Administrative inventory, including withdrawn and unprocessed items; never a public reader. */
export async function listIntelligence(input: unknown): Promise<BeforeJson<AdminIntelligence>> {
  const f = Filters.parse(input);
  const term = `%${f.q.replace(/[\\%_]/g, "\\$&")}%`;
  const days = f.window === "24h" ? 1 : f.window === "30d" ? 30 : 7;
  const manual = sql`(o.fields IS NOT NULL AND o.fields <> '{}'::jsonb)`;
  const state = f.state === "selected" ? sql`p.selected AND p.visibility <> 'withdrawn'`
    : f.state === "unselected" ? sql`NOT p.selected AND p.visibility <> 'withdrawn'`
    : f.state === "withdrawn" ? sql`p.visibility = 'withdrawn'`
    : f.state === "manual" ? manual
    : f.state === "failed" ? sql`a.processing_state = 'failed'` : sql`true`;
  const where = sql`(${f.window === "all"} OR a.discovered_at >= now() - ${days} * interval '1 day')
    AND (${!f.category} OR p.category = ${f.category}) AND (${!f.source} OR a.source_id = ${f.source})
    AND (${!f.q} OR a.id = ${f.q} OR a.url = ${f.q} OR a.title ILIKE ${term} OR p.title ILIKE ${term}) AND ${state}`;
  const join = sql`FROM articles a JOIN sources s ON s.id = a.source_id
    LEFT JOIN publications p ON p.article_id = a.id LEFT JOIN editorial_overrides o ON o.article_id = a.id`;
  const [rows, counts, sources] = await Promise.all([
    sql<BeforeJson<AdminIntelligence>["rows"]>`SELECT a.id, coalesce(p.title, a.title) AS title, a.url, s.name AS source,
      a.discovered_at, a.processing_state, p.visibility, p.selected, p.score, p.summary, p.category, p.eligible,
      coalesce(${manual}, false) AS manual ${join} WHERE ${where}
      ORDER BY a.discovered_at DESC, a.id LIMIT 30 OFFSET ${(f.page - 1) * 30}`,
    sql<{ n: number }[]>`SELECT count(*)::int AS n ${join} WHERE ${where}`,
    sql<AdminIntelligence["sources"]>`SELECT id, name FROM sources ORDER BY name, id`,
  ]);
  const total = counts[0]?.n ?? 0;
  return { filters: f, rows, sources, total, hasMore: f.page * 30 < total };
}
