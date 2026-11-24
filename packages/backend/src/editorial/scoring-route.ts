// 信源 → 评分档。单独成文件是为了让「路由」能脱离 worker 的被测：analyze.ts 会拉起整个管线
// （队列、模型、回执），而档位判定只依赖行业相关性档里那份信源绑定。
//
// 专用档的信源绑定不另抄一份清单：关务与石化化纤的口径就是 industry-relevance.ts 里那份
// whole + titled 列表——主题怎么筛，就怎么评分，两处不会漂。勒索档没有行业相关性档，
// 按信源标签路由（sources.json 的「勒索情报」）。没命中任何一条就是通用档，主站行为零改动。
import { isScoringProfile, type ScoringProfileKey } from "@yuanjian/industry/scoring-profiles";
import { INDUSTRY_PROFILES } from "../publication/industry-relevance.ts";

export function scoringProfileOf(source: { id: string; tags?: readonly string[] }): ScoringProfileKey {
  for (const name of Object.keys(INDUSTRY_PROFILES)) {
    if (!isScoringProfile(name)) continue;
    const profile = INDUSTRY_PROFILES[name]!;
    if (profile.whole.includes(source.id) || profile.titled.some((rule) => rule.sources.includes(source.id))) return name;
  }
  if (source.tags?.includes("勒索情报")) return "ransomware-monitor";
  return "general";
}
