// 看板的地址状态（PRD §4.4）：时间窗与四个下钻条件全部写在 URL 里，点图、点国家、点词都是换一个
// 地址，所以可复制分享、前进后退不丢状态，也不必为每个筛选再写一套客户端取数。
//
// 这里的函数只做「把看板状态拼成地址」和「把地址读成看板状态」两件事，不碰数据：一份响应回来的
// 生效条件（`data.filters` 与 `data.range`）才是真相，界面按它画胶囊和选中态。
import type { MonitorOverviewResponse, MonitorRange } from "@yuanjian/contracts/site";

/** 看板当前的地址状态。`dim` 是维度键（落库的那一个），不是卡片上的中文名。 */
export interface MonitorView {
  range: MonitorRange;
  dim: string | null;
  country: string | null;
  kw: string | null;
  entity: string | null;
  page: number;
}

/**
 * 一份看板回答读成地址状态：时间窗与页码取回答里的，维度取回答里的中文名对应的键。
 * 认不出来的维度（白名单里已经没有的旧键）宁可当作没筛，也不拼一个点不亮的地址。
 */
export function viewOf(data: Pick<MonitorOverviewResponse, "range" | "filters" | "page" | "dimensions">): MonitorView {
  const { filters } = data;
  return {
    range: data.range,
    dim: filters.dim ? (data.dimensions.find((dimension) => dimension.label === filters.dim || dimension.type === filters.dim)?.type ?? null) : null,
    country: filters.country,
    kw: filters.kw,
    entity: filters.entity,
    page: data.page,
  };
}

/** 地址里的筛选参数，顺序固定（range、dim、country、kw、entity、page），方便比对与缓存。 */
function searchOf(view: MonitorView): string {
  const params = new URLSearchParams();
  params.set("range", view.range);
  if (view.dim) params.set("dim", view.dim);
  if (view.country) params.set("country", view.country);
  if (view.kw) params.set("kw", view.kw);
  if (view.entity) params.set("entity", view.entity);
  if (view.page > 1) params.set("page", String(view.page));
  return `?${params.toString()}`;
}

/**
 * 换一个筛选后的地址。换任何筛选都回到第 1 页：留在第 3 页会让读者以为「筛完只剩这么点」，
 * 或者落在一个空的第 3 页上。只有显式给了页码（翻页）才保留它。
 */
export function monitorHref(key: string, view: MonitorView, patch: Partial<MonitorView> = {}): string {
  const next: MonitorView = { ...view, ...patch, page: patch.page ?? 1 };
  return `/monitors/${key}${searchOf(next)}`;
}

/** 点一个筛选：已经是它就去掉（再点一次取消），否则换成它。 */
export function toggle<T extends keyof Pick<MonitorView, "dim" | "country" | "kw" | "entity">>(view: MonitorView, field: T, value: string): Partial<MonitorView> {
  return { [field]: view[field] === value ? null : value } as Partial<MonitorView>;
}

/** 有没有生效中的筛选（时间窗不算）。 */
export function hasFilters(view: MonitorView): boolean {
  return !!(view.dim || view.country || view.kw || view.entity);
}
