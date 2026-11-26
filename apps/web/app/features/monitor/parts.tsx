// 看板四块图共用的外壳：一张卡、一个带说明的小标题、右上角放切换或计数。样式沿用站点的 card
// 与 token，明暗两套主题同一份代码（颜色一律取 CSS 变量，不写死）。
import type { ReactNode } from "react";

export function Panel({ title, hint, aside, children, className = "" }: { title: ReactNode; hint?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card p-4 lg:p-5 ${className}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 className="text-[13.5px] font-semibold text-ink">{title}</h2>
          {hint && <p className="mt-1 text-[12px] leading-relaxed text-ink-4">{hint}</p>}
        </div>
        {aside && <div className="shrink-0">{aside}</div>}
      </div>
      <div className="mt-3.5">{children}</div>
    </section>
  );
}

/** 一块图的空态：不画坐标系，也不留一条没有意义的 0 线。 */
export function PanelEmpty({ children }: { children: ReactNode }) {
  return <p className="rounded-tile bg-bg-sunk px-4 py-8 text-center text-[13px] text-ink-4">{children}</p>;
}

/** 顶部的核心指标：一个数、一个名字，必要时一行注。 */
export function Stat({ label, note, children }: { label: string; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] text-ink-4">{label}</dt>
      <dd className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        {children}
        {note && <span className="num text-[11.5px] text-ink-4">{note}</span>}
      </dd>
    </div>
  );
}
