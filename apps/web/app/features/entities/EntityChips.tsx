// 主体芯片：卡片、条目详情与主体进展页共用的一处渲染，点了就去主体进展页。
//
// 卡片整块由标题的 `after:absolute after:inset-0` 铺成链接，所以芯片这一行必须自己带
// `relative z-10`——不这样做，芯片看着可点，点下去却落在那张卡的链接上。
import { Link } from "react-router";
import { ENTITY_TYPE_LABELS, type EntityRef } from "@yuanjian/contracts/site";

export function EntityChips({ entities, max = 6, className = "" }: { entities?: readonly EntityRef[] | null; max?: number; className?: string }) {
  if (!entities?.length) return null;
  return (
    <div className={`relative z-10 flex flex-wrap items-center gap-1.5 ${className}`}>
      {entities.slice(0, max).map((entity) => (
        <Link
          key={entity.slug}
          to={`/entities/${encodeURIComponent(entity.slug)}`}
          title={`${entity.name} · ${ENTITY_TYPE_LABELS[entity.type] ?? entity.type} · 看主体进展`}
          className="chip max-w-[11em] hover:text-accent"
        >
          <span className="truncate">{entity.name}</span>
        </Link>
      ))}
    </div>
  );
}
