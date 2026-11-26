// 组件 4 · 高频词云 + 活跃主体（PRD §4.4）：关键词按词频映射字号，点一个词筛底部列表；
// 主体做成芯片，点一下筛 `entity=<slug>`（Phase 4 的主体进展页接管这个 slug）。
//
// 词云用 flex 换行而不是真的随机散布：词条可点、可聚焦、读屏能按顺序读出，字号就是唯一的权重。
import type { MonitorEntityCount, MonitorKeywordCount } from "@yuanjian/contracts/site";
import { IntentLink } from "../../components/ui/IntentLink";
import { monitorHref, toggle, type MonitorView } from "./params";
import { Panel, PanelEmpty } from "./parts";

/** 主体类型的界面名字：与 `industry/monitors.ts` 的六类一一对应（那里是落库的键，这里是显示）。 */
const ENTITY_TYPE_LABELS: Record<string, string> = {
  company: "企业",
  agency: "机构",
  threat_actor: "组织",
  product_material: "品种",
  industry_sector: "行业",
  regulation_cve: "漏洞/法规",
};

export function WordCloudChart({
  keywords, entities, view, monitorKey,
}: {
  keywords: MonitorKeywordCount[];
  entities: MonitorEntityCount[];
  view: MonitorView;
  monitorKey: string;
}) {
  const max = keywords[0]?.count ?? 0;
  return (
    <Panel title="高频词与活跃主体" hint="点一个词或一个主体，底部明细只留命中它的条目">
      {keywords.length === 0 ? (
        <PanelEmpty>这个时间窗里还没有抽取到关键词。</PanelEmpty>
      ) : (
        <ul className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1.5">
          {keywords.map((keyword) => {
            const active = view.kw === keyword.keyword;
            // 字号只跟词频走：1 条到最多条之间落在 12–26px，平方根压一下长尾。
            const size = max > 0 ? 12 + Math.sqrt(keyword.count / max) * 14 : 12;
            return (
              <li key={keyword.keyword}>
                <IntentLink
                  to={monitorHref(monitorKey, view, toggle(view, "kw", keyword.keyword))}
                  aria-current={active ? "true" : undefined}
                  title={`${keyword.keyword} · ${keyword.count} 条${active ? "（点击取消）" : ""}`}
                  className={`inline-block rounded-mark px-0.5 transition-colors ${
                    active ? "bg-accent-soft font-semibold text-accent" : keyword.count >= Math.max(2, max * 0.5) ? "font-medium text-ink-2 hover:text-accent" : "text-ink-3 hover:text-accent"
                  }`}
                  style={{ fontSize: `${Math.round(size * 10) / 10}px` }}
                >
                  {keyword.keyword}
                </IntentLink>
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-4 border-t border-line-soft pt-3">
        <p className="text-[12px] text-ink-4">活跃主体</p>
        {entities.length === 0 ? (
          <p className="mt-1.5 text-[12.5px] text-ink-4">这个时间窗里还没有抽取到主体。</p>
        ) : (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {entities.map((entity) => {
              const active = view.entity === entity.slug;
              return (
                <li key={entity.slug}>
                  <IntentLink
                    to={monitorHref(monitorKey, view, toggle(view, "entity", entity.slug))}
                    aria-current={active ? "true" : undefined}
                    title={`${entity.name} · ${ENTITY_TYPE_LABELS[entity.type] ?? entity.type} · ${entity.count} 条${active ? "（点击取消）" : ""}`}
                    className={`chip gap-1.5 ${active ? "border-accent/45 bg-accent-soft text-accent" : ""}`}
                  >
                    <span className="max-w-[10em] truncate font-medium">{entity.name}</span>
                    <span className="num text-[11px] text-ink-4">{entity.count}</span>
                  </IntentLink>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Panel>
  );
}
