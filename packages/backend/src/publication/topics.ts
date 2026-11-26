// Topics: stable slugs in three groups (companies, directions, content forms), defined by the industry
// pack (industry/topics.json) and read from there when the process starts. Which reports a topic takes
// is one SQL predicate, `membership`: a direction or a form takes its tags; a company takes the reports
// it is a subject of, but not those that only mention it — among several subject companies, its name must
// appear in the Chinese or the original title; a source-bound topic takes only that one source's reports,
// ignoring tags and titles, and lists every listed report of that source rather than the selected set —
// such a topic is a partner-fed board whose whole content is curated outside, so nothing waits for the
// scorer's threshold. A listed tag topic (`listed: true`, 勒索情报) works the same way for the same
// reason, except that its membership is still the tag: its desk keeps no seat in the site's selection
// (analyze.ts), so screening by the selected set would empty the board. Every other topic lists the
// selected set, one report per fact, as v1 and RSS do.
import type { CategoryKey } from "@yuanjian/contracts/taxonomy";
import { isScoringProfile } from "@yuanjian/industry/scoring-profiles";
import type {
  Brand, TopicGroup, TopicGroupKey, TopicLink, TopicPage, TopicSummary, TopicsResponse,
} from "@yuanjian/contracts/site";
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../config.ts";
import { sql } from "../db.ts";
import { ENTITIES } from "../editorial/vocabulary.ts";
import { cached, type Cached } from "../lib/cache.ts";
import { serverModules } from "../modules.ts";
import { ITEM_COLUMNS, ITEM_FROM, toFeedItemSummary, type ItemRow } from "./items.ts";
import { evidenceCondition, listedCondition, ownFactEvidenceCondition, seatedCondition, selectedCondition, storyReportCondition } from "./scope.ts";
import { industryCondition, isIndustryProfile } from "./industry-relevance.ts";
import { industryValueSql } from "./industry-value.ts";

export interface Topic {
  slug: string;
  name: string;
  group: TopicGroupKey;
  definition: string;
  /** Companies: the subject id (industry/taxonomy.ts ENTITIES). */
  entityId: string | null;
  /**
   * A source-bound topic: only reports from these source ids belong to it — tags and title patterns are
   * ignored. Empty for every other topic.
   */
  sourceIds: string[];
  /**
   * A source-bound topic also needs a relevance profile (industry-relevance.ts): a source's name is not
   * enough, since a ministry feed carries its own administration news as well. Null for tag topics.
   */
  relevance: string | null;
  /** Tags that put a report in the topic: a company's subject tag, a direction's or a form's tags. */
  tags: string[];
  /**
   * 列出「收录」而非「精选」的标签主题（勒索情报）：专用档不写通用分、也不坐全站精选的座位，
   * 照精选口径筛会一条都不剩；板块本身就是那批信源的全部公开条目。
   */
  listed: boolean;
  /**
   * 该主题的条目按哪个专用档的业务分排序。通用 `score` 在专用档上恒为 null，用它排等于不排；
   * 所以排序键只能是本档的 `domain_score`。标签主题（非信源绑定）没有行业相关性档，排名也就
   * 不能借用行业价值分。
   */
  desk: string | null;
  /** Companies: a title naming the company by any of its names (a PostgreSQL regular expression). */
  pattern: string | null;
  /** Companies: what a whole search query may call it. */
  aliases: string[];
}

interface TopicFile {
  groups: TopicGroup[];
  topics: Array<{
    slug: string; name: string; group: TopicGroupKey; entityId?: string; sourceId?: string; sourceIds?: string[]; relevance?: string;
    listed?: boolean; desk?: string; aliases?: string[]; tags?: string[]; definition: string;
  }>;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const nameParts = (name: string) => name.split("/").map((s) => s.trim()).filter(Boolean);

/** Any name of the company: the topic's name and its parts, the subject's names. Latin names match as whole words. */
function titlePattern(name: string, entityId: string): string {
  const e = ENTITIES[entityId];
  const names = new Set([name, ...nameParts(name), ...(e ? [e.name, ...e.aliases, ...(e.otherNames ?? [])] : [])]);
  return `(?<![A-Za-z])(${[...names].map(escape).join("|")})(?![A-Za-z])`;
}

const file = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/topics.json"), "utf8")) as TopicFile;

export const TOPIC_GROUPS: TopicGroup[] = file.groups;

export const TOPICS: Topic[] = file.topics.map((t) => {
  if (t.relevance !== undefined && !isIndustryProfile(t.relevance)) {
    throw new Error(`industry/topics.json: 主题 ${t.slug} 的相关性档未登记：${t.relevance}`);
  }
  // 排序键写错档名，页面只会静默按时间排（没有一条命中 profile），所以在这里就报出来。
  if (t.desk !== undefined && !isScoringProfile(t.desk)) {
    throw new Error(`industry/topics.json: 主题 ${t.slug} 的评分档未登记：${t.desk}`);
  }
  return {
    slug: t.slug,
    name: t.name,
    group: t.group,
    definition: t.definition,
    entityId: t.entityId ?? null,
    sourceIds: t.sourceIds ?? (t.sourceId ? [t.sourceId] : []),
    relevance: t.relevance ?? null,
    tags: t.entityId ? [`entity:${t.entityId}`] : (t.tags ?? []),
    listed: t.listed === true,
    desk: t.desk ?? null,
    pattern: t.entityId ? titlePattern(t.name, t.entityId) : null,
    aliases: t.entityId ? [t.slug, t.name, ...nameParts(t.name), ...(t.aliases ?? [])] : [],
  };
});

const BY_SLUG = new Map(TOPICS.map((t, position) => [t.slug, { topic: t, position }]));

export function findTopic(slug: string): Topic | null {
  return BY_SLUG.get(slug)?.topic ?? null;
}

const position = (slug: string) => BY_SLUG.get(slug)?.position ?? Number.MAX_SAFE_INTEGER;

export function topicLinks(slugs: string[]): TopicLink[] {
  return slugs.map((s) => findTopic(s)).filter((t): t is Topic => !!t).map((t) => ({ slug: t.slug, name: t.name }));
}

/** Stable browse links in the same order as the topic directory, without its counts or modules. */
export function topicBrowseLinks() {
  return TOPICS.map(({ slug, name, group }) => ({ slug, name, group }));
}

/**
 * One membership rule for topic discovery and a single topic's page and count. A source-bound topic
 * (`sourceIds` set) takes those sources' reports — reduced to the ones its industry relevance profile
 * accepts, since a source is a publisher, not a promise that every report is about the industry — and
 * ignores tags and titles; every other topic keeps the tag overlap — plus, for a company, the title
 * pattern.
 */
function topicMatch(
  tags: ReturnType<typeof sql>,
  pattern: ReturnType<typeof sql>,
  sourceIds: ReturnType<typeof sql>,
  relevance: ReturnType<typeof sql>,
) {
  return sql`((cardinality(${sourceIds}) > 0 AND p.source_id = ANY(${sourceIds}) AND ${industryCondition(relevance)})
    OR (cardinality(${sourceIds}) = 0 AND p.tags && ${tags} AND (${pattern} IS NULL OR p.title ~* ${pattern}
      OR coalesce(p.original_title, '') ~* ${pattern}
      OR (SELECT count(*) FROM unnest(p.tags) AS e(tag) WHERE e.tag LIKE 'entity:%') = 1)))`;
}

/**
 * The topics report `p` belongs to at `now`, in topic order. A source-bound topic takes every listed
 * report of its source; a listed tag topic takes every listed report carrying its tag (its desk keeps
 * no seat in the site's selection at all, see analyze.ts); every other topic takes the seated
 * (selected) reports whose tags meet the topic's — and, for a company, whose title names it or that
 * are the report's only subject company.
 */
export function topicMembership(topics: Topic[] = TOPICS, now: Date = new Date()) {
  const rows = topics.map((t) => ({
    slug: t.slug, tags: t.tags, pattern: t.pattern, source_ids: t.sourceIds, relevance: t.relevance,
    listed: t.listed, position: position(t.slug),
  }));
  return sql`ARRAY(
    SELECT t.slug FROM jsonb_to_recordset(${sql.json(rows)}::jsonb) AS t(slug text, tags text[], pattern text, source_ids text[], relevance text, listed boolean, position int)
    WHERE (CASE WHEN cardinality(t.source_ids) > 0 OR t.listed THEN ${listedCondition(now)} ELSE ${seatedCondition(now)} END)
      AND ${topicMatch(sql`t.tags`, sql`t.pattern`, sql`t.source_ids`, sql`t.relevance`)}
    ORDER BY t.position)`;
}

/** Report `p` matches topic `t` by tags, title pattern or source; the tag overlap comes first, for the tags index. */
function inTopic(t: Topic) {
  const pattern: ReturnType<typeof sql> = t.pattern === null ? sql`NULL::text` : sql`${t.pattern}::text`;
  return topicMatch(sql`${t.tags}::text[]`, pattern, sql`${t.sourceIds}::text[]`, sql`${t.relevance}::text`);
}

/** What topic `t`'s own page lists at `now`: its seated reports, or a listed topic's whole listed set. */
export function topicEntry(t: Topic, now: Date) {
  return sql`${t.sourceIds.length === 0 && !t.listed ? seatedCondition(now) : listedCondition(now)} AND ${inTopic(t)}`;
}

// ---------------------------------------------------------------------------------------------------
// The selected set by topic, read in one pass and kept a minute (counts may lag by that much; the
// rows of a page are checked again when read).

/** A selected report in the topic index: the facts about it that the topic pages and their modules' parts read. */
export interface TopicMember {
  id: string;
  /** The source it came from: the page interleaves sources so one agency's stream cannot fill the screen. */
  sourceId: string;
  at: Date;
  /** When the selected report became visible. */
  released: Date;
  title: string;
  /** The topics it belongs to, in topic order. */
  topics: string[];
  originalTitle: string | null;
  category: CategoryKey | null;
  tags: string[];
  score: number | null;
  /** 专用档的业务分与档名：列出型板块（勒索）的排序键，也是页面上显示的那个分。 */
  domainScore: number | null;
  scoreProfile: string | null;
  publishedAt: Date | null;
  /** Its source is a first-party one. */
  firstParty: boolean;
  /** The fact it reports, and that fact's subject, action and date when known. */
  factId: number | null;
  factSubject: string | null;
  factAction: string | null;
  factOccurredAt: Date | null;
  /** Earliest currently public selected evidence of the same fact, including replaced representatives. */
  factPublishedAt: Date | null;
  /** Whether its analysis found one event or several ("composite"). */
  scope: string | null;
  /** Its public story's id, when it belongs to one. */
  story: string | null;
}

interface SeatRow {
  id: string;
  source_id: string;
  at: Date;
  released: Date;
  title: string;
  original_title: string | null;
  published_at: Date | null;
  fact_published_at: Date | null;
  tags: string[];
  score: number | null;
  domain_score: number | null;
  score_profile: string | null;
  first_party: boolean;
  category: CategoryKey | null;
  fact_id: number | null;
  fact_subject: string | null;
  fact_action: string | null;
  fact_occurred_at: Date | null;
  scope: string | null;
  story: string | null;
  topics: string[];
}

interface TopicIndex {
  at: Date;
  /** Each topic's reports, newest first. */
  bySlug: Map<string, TopicMember[]>;
  /** What each module's part of the topic pages computed with the index, by the module's name. */
  modules: Map<string, unknown>;
}

/**
 * The full index or a bounded set of its candidates, with their current content and membership. The rows
 * are the seated reports, plus — so a partner-fed board can list them — the listed reports of every
 * source-bound topic in `topics`, and of every listed tag topic (勒索情报) by its own tags.
 */
async function readSeats(now: Date, ids?: string[], topics: Topic[] = TOPICS): Promise<TopicMember[]> {
  const bound = [...new Set(topics.flatMap((t) => t.sourceIds))];
  // 列出型标签主题（勒索）按标签选条目：它们的信源集合就是「带这个标签的源」，而条目归属仍由
  // topicMembership 的标签匹配决定，这里只是把候选集放宽到同一批标签，别漏掉。
  const listedTags = [...new Set(topics.filter((t) => t.listed).flatMap((t) => t.tags))];
  const rows = await sql<SeatRow[]>`
    WITH seats AS (
      SELECT p.article_id AS id, p.source_id, p.timeline_at AS at, coalesce(p.visible_after, p.timeline_at) AS released, p.title, p.score, (s.tier = 'T1') AS first_party,
        p.category, p.original_title, p.published_at, p.tags, p.fact_id, p.domain_score, p.score_profile,
        f.subject AS fact_subject, f.action AS fact_action, f.occurred_at AS fact_occurred_at, a.output->>'scope' AS scope,
        st.public_id::text AS story, ${topicMembership(topics, now)} AS topics
      FROM publications p JOIN sources s ON s.id = p.source_id
      LEFT JOIN facts f ON f.id = p.fact_id
      LEFT JOIN analyses a ON a.id = p.analysis_id
      LEFT JOIN stories st ON st.id = p.story_id AND st.merged_into IS NULL
      WHERE (${seatedCondition(now)}${bound.length ? sql` OR (p.source_id = ANY(${bound}::text[]) AND ${listedCondition(now)})` : sql``}${
        listedTags.length ? sql` OR (p.tags && ${listedTags}::text[] AND ${listedCondition(now)})` : sql``})
        ${ids ? sql`AND p.article_id = ANY(${[...new Set(ids)]}::text[])` : sql``}
    ), dates AS (
      SELECT p.fact_id, min(coalesce(p.published_at, p.timeline_at)) AS fact_published_at
      FROM publications p WHERE p.fact_id IN (SELECT fact_id FROM seats WHERE fact_id IS NOT NULL)
        AND ${selectedCondition(now)} AND ${ownFactEvidenceCondition()}
      GROUP BY p.fact_id
    )
    SELECT seats.*, dates.fact_published_at FROM seats LEFT JOIN dates ON dates.fact_id = seats.fact_id
    ORDER BY seats.at DESC, seats.id DESC`;
  return rows.map((r) => ({
    id: r.id, sourceId: r.source_id, at: r.at, released: r.released, title: r.title, topics: r.topics,
    score: r.score, domainScore: r.domain_score, scoreProfile: r.score_profile,
    firstParty: r.first_party, category: r.category, factId: r.fact_id, story: r.story,
    originalTitle: r.original_title, publishedAt: r.published_at, factPublishedAt: r.fact_published_at, tags: r.tags,
    factSubject: r.fact_subject, factAction: r.fact_action, factOccurredAt: r.fact_occurred_at, scope: r.scope,
  }));
}

/**
 * 多国官方口径的主题（关务）：同一天的内容按国别轮转排列。
 *
 * 美国联邦公报是按 agency 全量抓的，六个源一天能产出十几条；客户要看的是「各国海关今天说了什么」，
 * 而不是某一个国家的公告流水。所以同一天先把条目按国别分桶，再逐轮各取一条，让不同国家的官方
 * 口径交替出场，某个国家一天的批量公告也就不会整段占满屏幕。
 * 桶内仍保持「价值分 → 时间」的原顺序；哪个国家先开场，按该国有头条目的原名次。
 * 未登记的主题不受影响。
 * 两处都要用：索引里定「哪些条目进这一页」，取数后再排一次「这一页里怎么摆」——页面的最终
 * SQL 要按价值分重排一遍，索引里的顺序到不了前台。
 */
const MULTI_SOURCE_TOPICS = new Set(["customs-compliance"]);
const beijingDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });

/**
 * 信源 id 的国别：`web-th-customs-news` 取第二段 `th`，`rss-sg-customs-news` 取 `sg`。
 * 联邦公报是个例外——它是美国政府的统一发布口，按 agency 拆成六个源（`json-fr-ustr-documents`），
 * 第二段 `fr` 不是国别，仍算美国，否则六个源各占一桶，轮转就失效了。
 */
function sourceFamily(sourceId: string): string {
  if (sourceId.startsWith("json-fr-")) return "us";
  return sourceId.split("-")[1] ?? sourceId;
}

function interleaveByOrigin<T>(items: T[], origin: (item: T) => { family: string; day: string }): T[] {
  const out: T[] = [];
  let bucket: T[] = [];
  let day = "";
  const flush = () => {
    if (bucket.length === 0) return;
    const queues = new Map<string, T[]>();
    const firstAt = new Map<string, number>();
    bucket.forEach((item, i) => {
      const key = origin(item).family;
      const q = queues.get(key);
      if (q) q.push(item);
      else {
        queues.set(key, [item]);
        firstAt.set(key, i);
      }
    });
    const order = [...queues.keys()].sort((a, b) => firstAt.get(a)! - firstAt.get(b)!);
    let remaining = bucket.length;
    let i = 0;
    while (remaining > 0) {
      const next = queues.get(order[i % order.length]!)!.shift();
      if (next) {
        out.push(next);
        remaining -= 1;
      }
      i += 1;
    }
    bucket = [];
  };
  for (const item of items) {
    const d = origin(item).day;
    if (d !== day) {
      flush();
      day = d;
    }
    bucket.push(item);
  }
  flush();
  return out;
}

const seatOrigin = (m: TopicMember) => ({ family: sourceFamily(m.sourceId), day: beijingDay.format(m.at) });
const rowOrigin = (r: ItemRow) => ({ family: sourceFamily(r.source_id), day: beijingDay.format(r.timeline_at) });

/**
 * 列出型板块的排序键：北京日 DESC → 本档业务分 DESC（NULLS LAST）→ 时间 DESC → id DESC。
 *
 * 与页面查询（loadTopicPage 的 ORDER BY）逐字对齐——索引决定「哪些条目进这一页」，页面查询决定
 * 「这一页怎么摆」，两处口径不一致时翻页会出现重复或漏条。只认本档的 domain_score：别的档的分、
 * 通用分（这类源上恒为 null）都不参与，没回填的先按时间排在该日末尾。
 */
function deskOrder(desk: string) {
  return (a: TopicMember, b: TopicMember): number => {
    const dayA = beijingDay.format(a.at);
    const dayB = beijingDay.format(b.at);
    if (dayA !== dayB) return dayA < dayB ? 1 : -1;
    const sa = a.scoreProfile === desk ? a.domainScore : null;
    const sb = b.scoreProfile === desk ? b.domainScore : null;
    if (sa !== sb) {
      if (sa === null) return 1;
      if (sb === null) return -1;
      return sb - sa;
    }
    if (+a.at !== +b.at) return +b.at - +a.at;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  };
}

async function readIndex(now: Date): Promise<TopicIndex> {
  const members = (await readSeats(now)).filter((seat) => seat.topics.length > 0);
  const bySlug = new Map(TOPICS.map((t) => [t.slug, [] as TopicMember[]]));
  for (const seat of members) for (const slug of seat.topics) bySlug.get(slug)?.push(seat);
  for (const t of TOPICS) {
    if (!MULTI_SOURCE_TOPICS.has(t.slug)) continue;
    const list = bySlug.get(t.slug);
    if (list) bySlug.set(t.slug, interleaveByOrigin(list, seatOrigin));
  }
  // 列出型板块按本档业务分排：通用分在这类源上恒为 null，按时间排等于把最该看的埋在当天末尾。
  for (const t of TOPICS) {
    const list = bySlug.get(t.slug);
    if (list && t.desk) list.sort(deskOrder(t.desk));
  }
  const parts = serverModules().flatMap((m) => (m.topics?.page?.index ? [{ name: m.name, index: m.topics.page.index }] : []));
  return { at: now, bySlug, modules: new Map(await Promise.all(parts.map(async (p) => [p.name, await p.index(members, now)] as const))) };
}

const indexCache = cached(() => readIndex(new Date()), { freshMs: 60_000, maxStaleMs: 60_000 });
/** A given `now` reads afresh (tests, a clock other than this minute's). */
const topicIndex = (now?: Date) => (now ? readIndex(now) : indexCache.get());

const DAY = 86400_000;
const RECENT_DAYS = 30;
export const TOPIC_PAGE_SIZE = 20;

/** A company's initial, drawn as its mark. */
const monogram = (t: Topic): Brand => ({ src: null, monogram: t.name.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 1).toUpperCase(), raster: false });

/** Every company's mark, by its topic's slug. */
async function companyBrands(): Promise<Map<string, Brand>> {
  const companies = TOPICS.filter((t) => t.group === "company");
  const brands = new Map<string, Brand>(companies.map((t) => [t.slug, monogram(t)]));
  // The modules' marks over the monograms.
  for (const m of serverModules()) {
    if (!m.topics?.marks) continue;
    for (const [slug, mark] of Object.entries(await m.topics.marks())) if (brands.has(slug)) brands.set(slug, mark);
  }
  return brands;
}

const recentCount = (seats: TopicMember[], now: Date) => seats.filter((s) => s.at.getTime() > now.getTime() - RECENT_DAYS * DAY).length;

/** Thin topics keep their page but stay out of the sitemap and search engines. */
const isIndexable = (total: number, recent: number) => total >= 50 || (total >= 20 && recent > 0);

/** Reports to look at for a topic's newest one, in case the newest was withdrawn since the index was read. */
const LATEST_CANDIDATES = 3;

/**
 * Recheck only the reports a page may name: withdrawals and corrections, including the title and
 * membership, take effect even while counts are cached.
 */
async function currentSeats(ids: string[], now: Date, topics: Topic[] = TOPICS): Promise<Map<string, TopicMember>> {
  if (ids.length === 0) return new Map();
  return new Map((await readSeats(now, ids, topics)).map((s) => [s.id, s]));
}

function summarize(t: Topic, seats: TopicMember[], now: Date, brands: Map<string, Brand>, live: Map<string, TopicMember>): TopicSummary {
  const recent = recentCount(seats, now);
  const latest = seats.slice(0, LATEST_CANDIDATES).map((s) => live.get(s.id)).find((s) => s?.topics.includes(t.slug));
  return {
    slug: t.slug,
    name: t.name,
    group: t.group,
    definition: t.definition,
    brand: brands.get(t.slug) ?? null,
    total: seats.length,
    recent,
    indexable: isIndexable(seats.length, recent),
    latest: latest ? { title: latest.title, at: latest.at.toISOString() } : null,
  };
}

export async function listTopicSummaries(): Promise<TopicsResponse> {
  const [index, brands] = await Promise.all([topicIndex(), companyBrands()]);
  const live = await currentSeats(TOPICS.flatMap((t) => index.bySlug.get(t.slug)!.slice(0, LATEST_CANDIDATES).map((s) => s.id)), new Date());
  return { groups: TOPIC_GROUPS, topics: TOPICS.map((t) => summarize(t, index.bySlug.get(t.slug)!, index.at, brands, live)) };
}

export interface TopicCount {
  slug: string;
  pages: number;
  indexable: boolean;
  /** When a report last appeared in the topic. */
  changedAt: Date | null;
}

/** For the sitemap and IndexNow: every topic's pages and when they last changed. */
export async function topicPageCounts(now?: Date): Promise<TopicCount[]> {
  const index = await topicIndex(now);
  return TOPICS.map((t) => {
    const seats = index.bySlug.get(t.slug)!;
    return {
      slug: t.slug,
      pages: Math.max(1, Math.ceil(seats.length / TOPIC_PAGE_SIZE)),
      indexable: isIndexable(seats.length, recentCount(seats, index.at)),
      changedAt: seats.reduce<Date | null>((m, s) => (!m || s.released > m ? s.released : m), null),
    };
  });
}

const poolCounts = new Map<string, Cached<number>>();

/** Every listed report of the topic, selected or not (收录). */
function poolTotal(t: Topic, now?: Date): Promise<number> {
  const read = async (at: Date) => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM publications p WHERE ${listedCondition(at)} AND ${inTopic(t)}`)[0]?.n ?? 0;
  if (now) return read(now);
  let count = poolCounts.get(t.slug);
  if (!count) poolCounts.set(t.slug, (count = cached(() => read(new Date()), { freshMs: 60_000, maxStaleMs: 60_000 })));
  return count.get();
}

export async function loadTopicPage(slug: string, page: number, now?: Date): Promise<TopicPage | null> {
  const topic = findTopic(slug);
  if (!topic || !Number.isInteger(page) || page < 1) return null;
  const index = await topicIndex(now);
  const seats = index.bySlug.get(slug)!;
  const pageCount = Math.max(1, Math.ceil(seats.length / TOPIC_PAGE_SIZE));
  if (page > pageCount) return null;
  const ids = seats.slice((page - 1) * TOPIC_PAGE_SIZE, page * TOPIC_PAGE_SIZE).map((s) => s.id);
  const at = now ?? new Date();
  // Reports read again before the page names them: the newest few, for the topic's latest one, and the
  // ones the modules' parts may name.
  const recheck = seats.slice(0, LATEST_CANDIDATES).map((s) => s.id);
  const parts = serverModules().flatMap((m) => {
    const part = m.topics?.page?.read({ topic, page, members: seats, index: index.modules.get(m.name), now: at });
    return part ? [{ name: m.name, ...part }] : [];
  });
  for (const part of parts) recheck.push(...part.recheck);
  const [rows, pool, brands, live] = await Promise.all([
    ids.length
      ? sql<ItemRow[]>`SELECT ${ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id = ANY(${ids}::text[]) AND ${topicEntry(topic, at)}
          ORDER BY date_trunc('day', p.timeline_at AT TIME ZONE 'Asia/Shanghai') DESC,
            ${topic.desk
              // 列出型板块（勒索）：只认本档的业务分，别的档与通用分一律不参与，没回填的排到当日末尾。
              ? sql`(CASE WHEN p.score_profile = ${topic.desk} THEN p.domain_score END) DESC NULLS LAST,`
              // 定制主题按专用业务分排序；还没回填的条目退回确定性行业价值分，新旧数据无缝过渡。
              : topic.relevance
                ? sql`coalesce(p.domain_score, ${industryValueSql(topic.relevance)}) DESC,`
                : sql`0::int DESC,`}
            p.timeline_at DESC, p.article_id DESC`
      : [],
    poolTotal(topic, now),
    companyBrands(),
    currentSeats(recheck, at, [topic]),
  ]);
  const groupName = TOPIC_GROUPS.find((g) => g.key === topic.group)?.name ?? "";
  // The page's own SQL decides membership by value score; the rotation decides how they sit on screen.
  const ordered = MULTI_SOURCE_TOPICS.has(topic.slug) ? interleaveByOrigin(rows, rowOrigin) : rows;
  return {
    topic: { ...summarize(topic, seats, index.at, brands, live), groupName, poolTotal: pool },
    modules: Object.fromEntries(parts.map((part) => [part.name, part.part(live)])),
    items: ordered.map(toFeedItemSummary),
    page,
    pageCount,
    pageSize: TOPIC_PAGE_SIZE,
  };
}

const STORY_TOPICS = 6;

/** The topics of a story's reports, most reports first. */
export async function topicsOfStory(storyId: number, now = new Date()): Promise<TopicLink[]> {
  const rows = await sql<{ topics: string[] }[]>`
    SELECT DISTINCT ON (p.article_id) ${topicMembership(TOPICS, now)} AS topics
    FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
    JOIN sources s ON s.id = p.source_id
    WHERE f.story_id = ${storyId} AND ${evidenceCondition()} AND ${storyReportCondition(now)}
    ORDER BY p.article_id`;
  const reports = new Map<string, number>();
  for (const r of rows) for (const slug of r.topics) reports.set(slug, (reports.get(slug) ?? 0) + 1);
  const slugs = [...reports].sort(([a, x], [b, y]) => y - x || position(a) - position(b)).map(([slug]) => slug);
  return topicLinks(slugs.slice(0, STORY_TOPICS));
}
