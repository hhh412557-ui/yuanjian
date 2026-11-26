// One report in a feed. Desktop (≥ 961px): a white card beside the time rail. Phones: a compact row with
// the time in the source line, the bookmark at hand, the reason in one line and duplicate reports
// behind one button that opens a sheet. One markup, two presentations.
import { memo } from "react";
import { Link } from "react-router";
import { IntentLink } from "../../components/ui/IntentLink";
import type { GroupInfo, FeedItemSummary, TimelineFilters } from "@yuanjian/contracts/site";
import { CATEGORY_LABELS } from "@yuanjian/contracts/taxonomy";
import { ITEM_COPY, type TopicScoreMode } from "@yuanjian/site";
import { SameEventBadge, SelectedBadge } from "../../components/ui/Badge";
import { DomainScoreLabel, ScoreLabel } from "../../components/ui/Score";
import { beijingTime } from "@yuanjian/contracts/time";
import { CardCover, MediaThumbs, SourceLine, StarButton } from "./parts";
import { GroupButton, GroupSources } from "./ReadingGroup";
import { ItemFeedbackBar } from "./ItemFeedbackBar";
import { QuotedLine } from "../item/QuotedPost";
import { EntityChips } from "../entities/EntityChips";
import { rememberPreview } from "../item/preview";

export interface FeedItemProps {
  item: FeedItemSummary;
  group?: GroupInfo | null;
  filters?: TimelineFilters;
  read?: boolean;
  onOpen?: (id: string) => void;
  /** Show category and tags under the text (全部动态, topics, search). */
  showTags?: boolean;
  /** Show the category as a prominent topic badge in the metadata row. */
  showTopicBadge?: boolean;
  /**
   * Which score this list puts on the card: `general` (default) the AI score, `domain` the profile's
   * business score, `hidden` none at all (policy notices, where scoring an official document is rude).
   */
  scoreMode?: TopicScoreMode;
  /** The time the item sits at in its list; phones show it in the source line (desktop: on the rail). */
  at?: string;
}

export const FeedItem = memo(function FeedItem({ item, group, filters, read = false, onOpen, showTags = false, showTopicBadge = false, scoreMode = "general", at }: FeedItemProps) {
  const isX = item.channel === "x" && !!item.x;
  const open = () => {
    rememberPreview(item);
    onOpen?.(item.id);
  };
  const showSources = !!group && (group.additionalSourceCount > 0 || group.reportCount > 1);
  const tags = showTags ? item.tags.slice(0, 3) : [];

  return (
    <article className="relative min-w-0 lg:card lg:card-hover lg:px-[18px] lg:pb-[14px] lg:pt-[15px]" data-item-id={item.id}>
      <header className="flex min-h-[22px] items-center gap-1.5 text-[12.5px] leading-[18px] text-ink-4 lg:min-h-[18px] lg:gap-2">
        {showTopicBadge && item.category && (
          <Link
            to={`/all?category=${item.category}`}
            aria-label={`按主题筛选：${CATEGORY_LABELS[item.category]}`}
            className="inline-flex h-[20px] max-w-[132px] shrink-0 items-center truncate rounded-full border border-accent/25 bg-accent-soft px-2.5 text-[11px] font-medium leading-none text-accent transition-colors hover:border-accent/45 hover:bg-accent/15 lg:max-w-none"
          >
            {CATEGORY_LABELS[item.category]}
          </Link>
        )}
        <SourceLine item={item} className="text-ink-4" />
        {at && (
          <time dateTime={at} className="mono shrink-0 text-[12px] lg:hidden">
            · {beijingTime(at)}
          </time>
        )}
        {item.selected && (
          <span className="hidden lg:inline-flex">
            {item.sameEvent ? <SameEventBadge /> : <SelectedBadge />}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1 pl-2 lg:gap-1.5">
          {scoreMode === "domain" ? (
            // Custom topics: the business score speaks to "does this change my cargo/my patch/my buying",
            // which the general AI score does not. Before the worker has scored an item, show nothing
            // rather than the AI score — a customer reading "AI 评分 72" on a tariff notice learns nothing.
            <>
              <span className="hidden lg:inline-flex">
                <DomainScoreLabel domainScore={item.domainScore} />
              </span>
              <span className="lg:hidden">
                <DomainScoreLabel domainScore={item.domainScore} compact />
              </span>
            </>
          ) : scoreMode === "general" ? (
            <>
              <span className="hidden lg:inline-flex">
                <ScoreLabel score={item.score} />
              </span>
              <span className="lg:hidden">
                <ScoreLabel score={item.score} compact />
              </span>
            </>
          ) : null}
          <span className="-my-[11px] -mr-3 inline-flex lg:-my-1 lg:mr-0">
            <StarButton item={item} className="size-11 lg:size-[26px]" />
          </span>
        </span>
      </header>

      {isX ? (
        item.summary ? <p className={`mt-1.5 whitespace-pre-line text-[15px] leading-[1.75] line-clamp-5 lg:mt-2 lg:line-clamp-4 ${read ? "text-ink-4" : "text-ink"}`}>
          <IntentLink viewTransition to={`/items/${item.id}`} onClick={open} className="after:absolute after:inset-0 after:content-['']">
            {item.summary}
          </IntentLink>
        </p> : <IntentLink viewTransition to={`/items/${item.id}`} onClick={open} aria-label={`查看 ${item.x!.authorName} 的帖子`} className="absolute inset-0" />
      ) : (
        <>
          <h3 className={`mt-1.5 line-clamp-2 text-[17px] font-[650] leading-[1.5] lg:mt-2 lg:line-clamp-none lg:leading-[1.55] ${read ? "text-ink-4" : "text-ink"}`}>
            <IntentLink viewTransition to={`/items/${item.id}`} onClick={open} className="after:absolute after:inset-0 after:content-['']">
              {item.title}
            </IntentLink>
          </h3>
          {/* A title-only listing (a notice whose link is the PDF) carries its title as the summary;
              printing it twice says nothing new. */}
          {item.summary && item.summary !== item.title && <p className="mt-1 line-clamp-2 text-[14.5px] leading-[1.7] text-ink-3 lg:mt-2 lg:line-clamp-3 lg:text-[15px] lg:leading-[1.75]">{item.summary}</p>}
        </>
      )}

      {isX && item.x!.media.length > 0 && <MediaThumbs media={item.x!.media} className="mt-2.5" />}
      {isX && item.x!.quoted?.text && <QuotedLine quoted={item.x!.quoted} />}
      {!isX && item.cover && <CardCover cover={item.cover} className="mt-2.5 lg:mt-3" />}

      {/* 主体芯片：点进 /entities/:slug。这一行自带 relative z-10，否则整卡链接（标题的
          after:inset-0）会盖在上面，芯片看着可点、点下去却换了页面。 */}
      <EntityChips entities={item.entities} className="mt-2" />

      {(tags.length > 0 || (showTags && item.category && !showTopicBadge)) && (
        <div className="relative z-10 mt-2 hidden flex-wrap gap-x-2.5 gap-y-1 text-[12px] text-ink-4 lg:flex">
          {showTags && item.category && !showTopicBadge && (
            <Link to={`/all?category=${item.category}`} className="hover:text-accent">
              {CATEGORY_LABELS[item.category]}
            </Link>
          )}
          {tags.map((t) => (
            <Link key={t} to={`/all?tag=${encodeURIComponent(t)}`} className="hover:text-accent">
              #{t}
            </Link>
          ))}
        </div>
      )}

      {item.sameEvent && (
        <p className="relative z-10 mt-2 line-clamp-1 text-[12.5px] text-ink-4">
          同一新闻，精选展示
          <Link viewTransition to={`/items/${item.sameEvent.id}`} className="text-ink-3 transition-colors hover:text-accent">
            《{item.sameEvent.title}》
          </Link>
        </p>
      )}
      {group && showSources && (
        <div className="mt-2 hidden lg:block">
          <GroupSources group={group} filters={filters} parentId={item.id} />
        </div>
      )}

      {item.reason && (
        <div className="mt-1 lg:mt-3 lg:border-t lg:border-line-soft lg:pt-3">
          <p className="line-clamp-1 text-[13px] leading-[1.65] text-note lg:line-clamp-none lg:leading-[1.75]">{`${ITEM_COPY.reasonLabel}：`}{item.reason}</p>
        </div>
      )}

      {/* 读者对这条的判断：卡片上只留两个小按钮，原因与备注点在原地展开。 */}
      <ItemFeedbackBar id={item.id} compact className="mt-2" />

      {/* Phones: duplicate reports open in a sheet. */}
      {group && showSources && <GroupButton group={group} filters={filters} parentId={item.id} />}
    </article>
  );
});
