import { SCORING_AXES, SCORING_PROFILE_LABELS, type DomainScoreView } from "@yuanjian/contracts/site";
import { ITEM_COPY } from "@yuanjian/site";

/**
 * The AI score as a small pill, tinted by tier instead of drawn as a bar: strong picks (85+) in a wash of
 * warm red, solid ones (70+) in the accent, the rest as quiet text. The score itself is unchanged.
 */
const TIERS = [
  { min: 85, className: "bg-hot/10 text-hot ring-hot/25" },
  { min: 70, className: "bg-accent-soft text-accent ring-accent/20" },
  { min: 0, className: "text-ink-4 ring-line-soft" },
];

/** The score readers see: none when the site keeps scores from them. */
export function shownScore(score: number | null): number | null {
  return ITEM_COPY.showScore ? score : null;
}

/** "AI 评分 · 88" on desktop cards; `compact` keeps only the number (phones). */
export function ScoreLabel({ score, compact = false }: { score: number | null; compact?: boolean }) {
  const shown = shownScore(score);
  if (shown === null) return null;
  const value = Math.round(shown);
  const tier = TIERS.find((t) => value >= t.min)!;
  return (
    <span
      title={`AI 评分 ${value}/100`}
      aria-label={`AI 评分 ${value} 分`}
      className={`inline-flex h-[20px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 ring-1 ring-inset ${tier.className}`}
    >
      {!compact && (
        <>
          <span className="text-[11px] font-medium leading-none opacity-80">AI 评分</span>
          <span className="h-2.5 w-px bg-current opacity-25" aria-hidden="true" />
        </>
      )}
      <span className="mono text-[12.5px] font-bold leading-none tabular-nums">{value}</span>
    </span>
  );
}

/**
 * 定制主题的业务分：「业务分 · 88」。与 AI 评分刻意不同名——客户看到的这个数衡量的是
 * 「这条材料会不会改变我的货/我的处置/我的采购」，而不是「今天值不值得打开」。
 */
export function DomainScoreLabel({ domainScore, compact = false }: { domainScore: DomainScoreView | null | undefined; compact?: boolean }) {
  if (!domainScore || !ITEM_COPY.showScore) return null;
  const value = Math.round(domainScore.score);
  const tier = TIERS.find((t) => value >= t.min)!;
  const profile = SCORING_PROFILE_LABELS[domainScore.profile] ?? "业务";
  return (
    <span
      title={`${profile}业务分 ${value}/100`}
      aria-label={`${profile}业务分 ${value} 分`}
      className={`inline-flex h-[20px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 ring-1 ring-inset ${tier.className}`}
    >
      {!compact && (
        <>
          <span className="text-[11px] font-medium leading-none opacity-80">业务分</span>
          <span className="h-2.5 w-px bg-current opacity-25" aria-hidden="true" />
        </>
      )}
      <span className="mono text-[12.5px] font-bold leading-none tabular-nums">{value}</span>
    </span>
  );
}

/**
 * 五轴拆解：每轴一条横向进度条（0–10 折算成百分比），标签与顺序来自契约包的 SCORING_AXES。
 * 只画当前档自己的五轴——不同档的轴名不通用，混着画会让客户看不懂。
 */
export function ScoreAxes({ domainScore }: { domainScore: DomainScoreView | null | undefined }) {
  if (!domainScore) return null;
  const axes = Object.entries(SCORING_AXES)
    .filter(([, meta]) => meta.profile === domainScore.profile)
    .sort((a, b) => a[1].order - b[1].order);
  if (!axes.length) return null;
  return (
    <dl className="space-y-2">
      {axes.map(([key, meta]) => {
        const value = Math.max(0, Math.min(10, Math.round(domainScore.axes[key] ?? 0)));
        return (
          <div key={key} className="min-w-0">
            <div className="flex items-baseline justify-between gap-2 text-[12px]">
              <dt className="truncate text-ink-3" title={meta.hint}>{meta.label}</dt>
              <dd className="mono shrink-0 tabular-nums text-ink-4">{value}</dd>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line-soft" role="img" aria-label={`${meta.label} ${value} 分（满分 10）`}>
              <div className="h-full rounded-full bg-accent" style={{ width: `${value * 10}%` }} />
            </div>
          </div>
        );
      })}
    </dl>
  );
}
