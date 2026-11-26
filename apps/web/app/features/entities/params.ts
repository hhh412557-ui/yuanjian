// 主体进展的地址状态（PRD §5.3）：类型、主题、时间窗与维度筛选全写在 URL 里，点一个 Tab 或一个
// 维度就是换一个地址——可复制、可前进后退，也不必为每个筛选再写一套客户端取数。
//
// 这里只做「拼地址」与「读地址」两件事，不碰数据：一份回答里的 `type` / `range` / `filters` 才是真相。
import type { EntityBoardResponse, EntityDetailResponse, MonitorRange } from "@yuanjian/contracts/site";

/** 分类榜的地址状态。`type` 是六类主体的键，null 是全部。 */
export interface EntityBoardView {
  type: string | null;
  /** 跟着地址走但不给界面的筛选（从主题页或外部链接进来时保留它）。 */
  topic: string | null;
  range: MonitorRange;
  page: number;
}

/** 分类榜的查询串：顺序固定，方便比对与缓存。 */
function boardSearch(view: EntityBoardView): string {
  const params = new URLSearchParams();
  if (view.type) params.set("type", view.type);
  if (view.topic) params.set("topic", view.topic);
  params.set("range", view.range);
  if (view.page > 1) params.set("page", String(view.page));
  return `?${params.toString()}`;
}

/**
 * 换一个筛选后的地址。换类型或时间窗都回到第 1 页：留在第 3 页会让读者以为「筛完只剩这么点」。
 * 只有显式给页码（翻页）才保留它。
 */
export function entityBoardHref(view: EntityBoardView, patch: Partial<EntityBoardView> = {}): string {
  return `/entities${boardSearch({ ...view, ...patch, page: patch.page ?? 1 })}`;
}

/** 一份回答读成地址状态：类型与时间窗取回答里的，主题也从回答里回读。 */
export function boardViewOf(data: Pick<EntityBoardResponse, "type" | "topic" | "range" | "page">): EntityBoardView {
  return { type: data.type, topic: data.topic?.slug ?? null, range: data.range, page: data.page };
}

/** 主体页的地址状态：维度键（落库的那一个）与页码。 */
export interface EntityView {
  dim: string | null;
  page: number;
}

function detailSearch(view: EntityView): string {
  const params = new URLSearchParams();
  if (view.dim) params.set("dim", view.dim);
  if (view.page > 1) params.set("page", String(view.page));
  const query = params.toString();
  return query ? `?${query}` : "";
}

export function entityHref(slug: string, view: EntityView, patch: Partial<EntityView> = {}): string {
  return `/entities/${encodeURIComponent(slug)}${detailSearch({ ...view, ...patch, page: patch.page ?? 1 })}`;
}

export function detailViewOf(data: Pick<EntityDetailResponse, "filters" | "page">): EntityView {
  return { dim: data.filters.dim, page: data.page };
}

/** 点一个维度：已经是它就去掉（再点一次取消），否则换成它。 */
export function toggleDim(view: EntityView, key: string): Partial<EntityView> {
  return { dim: view.dim === key ? null : key };
}
