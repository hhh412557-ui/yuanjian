// 组件 3 · 离线世界地图（PRD §4.4）：按国家条数分级着色，悬浮看名字与条数，点一个国家下钻、再点取消。
//
// 地图几何是构建前生成的内置路径（./world-map.ts），不加载任何外部 CDN 与地图库，SSR 直接画出来，
// 不需要 `window`，也就没有水合不一致。110m 数据里没有面的小国（新加坡、香港这类）用投影后的一个
// 点表示；右边的紧凑排行是它们的第二入口——点一个小点比点排行难，而 110m/50m 都没有几何的那 13 个
// 国家（法国海外省一类）只有排行这一个入口，所以排行能展开到全部，不能只留前 8。
import { useState } from "react";
import { useNavigate } from "react-router";
import type { MonitorCountryCount } from "@yuanjian/contracts/site";
import { IntentLink } from "../../components/ui/IntentLink";
import { countryName, countryRows, countByCountry, shadeLevel, SHADE_OPACITY } from "./geo";
import { monitorHref, toggle, type MonitorView } from "./params";
import { Panel, PanelEmpty } from "./parts";
import { WORLD_MAP_MARKS, WORLD_MAP_PATHS, WORLD_MAP_VIEWBOX } from "./world-map.ts";

const FILL_OF_EMPTY = "var(--line-soft)";
/** 排行先给前 8 个：第一屏留给最常见的受害国家，其余一键展开。 */
const RANK_LIMIT = 8;

export function WorldMapChart({ countries, view, monitorKey, rangeLabel }: { countries: MonitorCountryCount[]; view: MonitorView; monitorKey: string; rangeLabel: string }) {
  const navigate = useNavigate();
  const [hover, setHover] = useState<{ code: string; x: number; y: number } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const counts = countByCountry(countries);
  const max = countries[0]?.count ?? 0;
  const ranked = countryRows(countries, expanded ? countries.length : RANK_LIMIT);
  const hovered = hover ? { code: hover.code, count: counts.get(hover.code) ?? 0, zh: countryName(hover.code), en: countryName(hover.code, "en") } : null;
  const open = (code: string) => () => navigate(monitorHref(monitorKey, view, toggle(view, "country", code)));

  const paint = (code: string) => {
    const count = counts.get(code) ?? 0;
    const level = shadeLevel(count, max);
    return level === 0 ? { fill: FILL_OF_EMPTY, fillOpacity: 1 } : { fill: "var(--accent)", fillOpacity: SHADE_OPACITY[level] };
  };

  if (countries.length === 0) {
    return (
      <Panel title="国家与地区" hint={`${rangeLabel}内命中条目按受害/发布国家分布`}>
        <PanelEmpty>这个时间窗里还没有抽取到国家/地区。</PanelEmpty>
      </Panel>
    );
  }

  return (
    <Panel
      title="国家与地区"
      hint={`${rangeLabel}内按国家/地区分级着色，点一个国家下钻`}
      aside={<span className="num text-[12px] text-ink-4">{countries.length} 个国家/地区</span>}
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_220px] lg:items-start">
        <div className="relative">
          <svg
            viewBox={WORLD_MAP_VIEWBOX}
            className="w-full overflow-visible"
            role="img"
            aria-label={`世界地图：${ranked.map((row) => `${row.zh} ${row.count} 条`).join("，")}`}
            onPointerLeave={() => setHover(null)}
          >
            {Object.entries(WORLD_MAP_PATHS).map(([code, d]) => {
              const count = counts.get(code) ?? 0;
              const active = view.country === code;
              return (
                <path
                  key={code}
                  d={d}
                  data-country={code}
                  fillRule="evenodd"
                  {...paint(code)}
                  stroke={active ? "var(--accent)" : "var(--surface)"}
                  strokeWidth={active ? 1.4 : 0.5}
                  strokeLinejoin="round"
                  className={count > 0 ? "cursor-pointer transition-[fill-opacity]" : ""}
                  onClick={count > 0 ? open(code) : undefined}
                  onPointerMove={
                    count > 0
                      ? (event) => {
                          const box = event.currentTarget.closest("svg")!.getBoundingClientRect();
                          setHover({ code, x: ((event.clientX - box.left) / box.width) * 100, y: ((event.clientY - box.top) / box.height) * 100 });
                        }
                      : undefined
                  }
                />
              );
            })}
            {Object.entries(WORLD_MAP_MARKS).map(([code, [cx, cy]]) => {
              const count = counts.get(code) ?? 0;
              if (count === 0) return null;
              const active = view.country === code;
              return (
                <g key={code} data-country={code} className="cursor-pointer" onClick={open(code)}>
                  {/* 小圆点本身太小，点不中：外面套一个透明的命中圈。 */}
                  <circle cx={cx} cy={cy} r="9" fill="transparent" />
                  <circle
                    cx={cx}
                    cy={cy}
                    r={active ? 7 : 5.5}
                    fill="var(--accent)"
                    fillOpacity={SHADE_OPACITY[shadeLevel(count, max)]}
                    stroke={active ? "var(--accent)" : "var(--surface)"}
                    strokeWidth={active ? 1.6 : 1}
                    onPointerMove={(event) => {
                      const box = event.currentTarget.closest("svg")!.getBoundingClientRect();
                      setHover({ code, x: ((event.clientX - box.left) / box.width) * 100, y: ((event.clientY - box.top) / box.height) * 100 });
                    }}
                  />
                </g>
              );
            })}
          </svg>
          {hover && hovered && (
            <div
              className="pointer-events-none absolute z-10 whitespace-nowrap rounded-control border border-line bg-surface px-2.5 py-1.5 text-[12px] leading-snug shadow-pop"
              style={{ left: `${Math.min(84, Math.max(16, hover.x))}%`, top: `${hover.y}%`, transform: "translate(-50%, -128%)" }}
            >
              <div className="font-semibold text-ink">{hovered.zh}</div>
              <div className="mt-0.5 flex items-baseline gap-1.5 text-ink-3">
                <span className="num font-semibold text-ink">{hovered.count}</span> 条
                <span className="truncate text-[11px] text-ink-4">{hovered.en}</span>
              </div>
            </div>
          )}
        </div>
        <ol className="space-y-0.5">
          {ranked.map((row) => {
            const active = view.country === row.code;
            return (
              <li key={row.code}>
                <IntentLink
                  to={monitorHref(monitorKey, view, toggle(view, "country", row.code))}
                  aria-current={active ? "true" : undefined}
                  title={active ? `取消「${row.zh}」筛选` : `只看${row.zh}`}
                  className={`flex items-center gap-2 rounded-mark px-1.5 py-1 text-[12.5px] transition-colors ${
                    active ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate">{row.zh}</span>
                  <span className="relative hidden h-1 w-10 overflow-hidden rounded-full bg-bg-sunk sm:block" aria-hidden="true">
                    <span className="block h-full rounded-full bg-accent/50" style={{ width: `${max > 0 ? Math.max(6, Math.round((row.count / max) * 100)) : 0}%` }} />
                  </span>
                  <span className="num w-6 text-right font-semibold text-ink">{row.count}</span>
                </IntentLink>
              </li>
            );
          })}
          {countries.length > RANK_LIMIT && (
            <li>
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded((value) => !value)}
                className="mt-1 w-full rounded-mark px-1.5 py-1.5 text-left text-[12px] text-ink-4 transition-colors hover:text-accent"
              >
                {expanded ? "只看前 8 个" : `展开全部 ${countries.length} 个国家/地区`}
              </button>
            </li>
          )}
        </ol>
      </div>
      <p className="mt-3 border-t border-line-soft pt-2.5 text-[11.5px] leading-relaxed text-ink-4">
        地图为内置精简世界边界（Natural Earth 公共领域数据），不依赖外部服务；两个字母的国家码按 ISO 3166-1 对应。面积过小的国家与地区以圆点绘出，也可用上方排行点选。
      </p>
    </Panel>
  );
}
