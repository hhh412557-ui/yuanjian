// 组件 1 · 维度切分栏（PRD §4.4）：这个域的白名单维度一张卡都不少，条目数为 0 的也画出来——
// 少一张卡，读者会以为这一类已经没有了。点卡片筛这一类，再点一次取消。
//
// 占比的分母是「时间窗 + 国家/关键词/主体」的条目数（接口的 totals.windowEvents），不含维度本身：
// 否则点了一个维度，其余卡片的占比全变成 0，读者再也没法换一个维度看。
import type { MonitorDimensionCount } from "@yuanjian/contracts/site";
import { IntentLink } from "../../components/ui/IntentLink";
import { monitorHref, toggle, type MonitorView } from "./params";

export function DimensionStrip({ dimensions, view, monitorKey }: { dimensions: MonitorDimensionCount[]; view: MonitorView; monitorKey: string }) {
  return (
    <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
      {dimensions.map((dimension) => {
        const active = view.dim === dimension.type;
        const share = Math.round(dimension.share * 100);
        return (
          <li key={dimension.type}>
            <IntentLink
              to={monitorHref(monitorKey, view, toggle(view, "dim", dimension.type))}
              aria-current={active ? "true" : undefined}
              title={active ? `取消「${dimension.label}」筛选` : `只看${dimension.label}`}
              className={`flex h-full flex-col justify-between rounded-tile border px-3 py-2.5 transition-colors ${
                active
                  ? "border-accent/45 bg-accent-soft"
                  : "border-line-soft bg-surface-2 hover:border-line-strong hover:bg-bg-sunk"
              }`}
            >
              <span className={`text-[12.5px] leading-snug ${active ? "font-semibold text-accent" : "text-ink-3"}`}>{dimension.label}</span>
              <span className="mt-2 flex items-end justify-between gap-2">
                <span className="num text-[20px] font-semibold leading-none tracking-[-0.01em] text-ink">{dimension.count.toLocaleString("zh-CN")}</span>
                <span className="num text-[11.5px] leading-none text-ink-4">{share}%</span>
              </span>
              <span className="mt-2 block h-1 overflow-hidden rounded-full bg-bg-sunk" aria-hidden="true">
                <span className={`block h-full rounded-full ${active ? "bg-accent" : "bg-accent/45"}`} style={{ width: `${Math.min(100, share)}%` }} />
              </span>
            </IntentLink>
          </li>
        );
      })}
    </ul>
  );
}
