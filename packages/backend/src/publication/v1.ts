// v1 items and the selected sync (snapshot + changes), read from the same public read layer.
import type { PublicApiCategoryKey } from "@yuanjian/contracts/taxonomy";
import { sql, type Db } from "../db.ts";
import { decodeCursor, decodeSignedCursor, encodeCursor, encodeSignedCursor, InvalidCursorError, queryBinding } from "../lib/cursor.ts";
import { newShortId } from "../lib/ids.ts";
import { publicCategoryKeys, API_ITEM_COLUMNS, API_ITEM_FROM, type ApiItemRow } from "./items.ts";
import { industryProfileCondition } from "./industry-relevance.ts";
import { listedCondition, seatedCondition } from "./scope.ts";
import { expandSynonyms, publicMatchCondition, searchGroups, withSearchCapacity } from "./pool.ts";
import { planRoutineBatches } from "./list-guards.ts";
import { sharedSearch } from "../lib/cache.ts";
import { v1Payload, type V1ItemPayload } from "./publish.ts";
import { itemUrl } from "./links.ts";
import { SITE } from "@yuanjian/site";

export interface V1ItemsQuery {
  mode: "selected" | "all";
  /** 24h/7d 面向所有调用方；30d/all 只由 MCP 的不限期 token 走到这里（公开 HTTP API 不放行）。 */
  window: "24h" | "7d" | "30d" | "all";
  by: "timeline" | "published";
  categories: PublicApiCategoryKey[] | null;
  /** MCP 行业主题的相关性档；命中内容与 categories 取并集，公开 HTTP 调用不传。 */
  industryRelevance?: readonly string[] | null;
  q: string | null;
  limit: number;
  cursor: string | null;
  /**
   * 事件级视图：同一 fact_id 只出一条代表，并给同源同日批量常规条目设限额（MCP 列表打开它）。
   * 不传时保持 JSON 接口「每条公开报道都出」的既有口径。
   */
  eventLevel?: boolean;
}

export interface V1ItemsResult {
  schemaVersion: 1;
  query: { mode: string; categories: PublicApiCategoryKey[] | null; window: string; q: string | null; by: string; ordering: string };
  items: V1ItemPayload[];
  page: {
    count: number;
    hasMore: boolean;
    nextCursor: string | null;
    /** 被护栏折叠、没有进入这一页的条目（同源同日批量常规漏洞），如实告诉调用方。 */
    folded?: { kind: "routine-batch"; count: number }[];
  };
}

export function rowToV1(row: ApiItemRow): V1ItemPayload {
  return v1Payload({
    articleId: row.id, title: row.title, originalTitle: row.original_title, summary: row.summary, sourceName: row.source_name,
    url: row.url, publishedAt: row.published_at, discoveredAt: row.discovered_at, category: row.category,
    score: row.score === null ? null : Number(row.score), selected: row.selected, reason: row.reason,
  });
}

function normalizeCategories(categories: readonly PublicApiCategoryKey[] | null): PublicApiCategoryKey[] | null {
  return categories?.length ? [...new Set(categories)].sort() : null;
}

function normalizeRelevance(relevance: readonly string[] | null | undefined): string[] {
  return relevance?.length ? [...new Set(relevance)].sort() : [];
}

export function v1ItemsCacheKey(q: V1ItemsQuery): string {
  return JSON.stringify([q.mode, q.window, q.by, normalizeCategories(q.categories), normalizeRelevance(q.industryRelevance), q.q, q.limit, q.cursor, q.eventLevel === true]);
}

/** Search callers across HTTP and tools share one read. */
export const v1Items = sharedSearch(
  v1ItemsCacheKey,
  queryItems, (q) => !!q.q?.trim(),
);

async function queryItems(query: V1ItemsQuery, now: Date): Promise<V1ItemsResult> {
  const windowMs = query.window === "24h" ? 86400000 : query.window === "7d" ? 7 * 86400000 : query.window === "30d" ? 30 * 86400000 : null;
  // all = 不设时间下限；其余窗口从各自起点起算。
  const windowStart = windowMs === null ? null : new Date(now.getTime() - windowMs);
  const categories = normalizeCategories(query.categories);
  const relevance = normalizeRelevance(query.industryRelevance);
  const binding = queryBinding({ m: query.mode, w: query.window, b: query.by, c: categories, r: relevance, q: query.q });
  // by=timeline is the site's own order: a selected item at its reading-group anchor, anything else at its timeline time.
  const sortCol = query.by === "published" ? sql`coalesce(p.published_at, p.discovered_at)` : query.mode === "selected" ? sql`p.sort_at` : sql`p.timeline_at`;
  let cursorAfter: { a: number; i: string } | null = null;
  if (query.cursor) {
    const c = decodeCursor<{ a: number; i: string; c: string }>("it3", query.cursor);
    if (c.c !== binding || !Number.isSafeInteger(c.a) || !Number.isFinite(new Date(c.a).getTime())
      || typeof c.i !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(c.i)) throw new InvalidCursorError("cursor does not belong to this query");
    // The rolling window slid past the anchor: tell the client instead of returning an empty page.
    if (windowStart && c.a < windowStart.getTime()) throw new InvalidCursorError("the rolling window moved past this cursor");
    cursorAfter = { a: c.a, i: c.i };
  }
  const scope = query.mode === "selected" ? seatedCondition(now) : listedCondition(now);
  // 检索词先做同义词/实体别名扩展：字节跳动 ⇄ ByteDance、国家电网公司 ⇄ 国家电网。
  const groups = query.q ? await expandSynonyms(searchGroups(query.q)) : [];
  // 关键词列表本身已经很窄，不做批量限额；无关键词的列表才需要防同源刷屏（list-guards.ts）。
  const keywords = groups.length > 0;
  // 行业主题的内容 category 常是 current-affairs/null，不能靠粗颗粒 category 命中；
  // 与 categories 取并集，既让关务/石化按自己的相关性档拿到内容，也不影响混合主题里的其余方向。
  const categoryFilter = (() => {
    const keys = publicCategoryKeys(categories);
    return keys.length ? sql`p.category IN ${sql(keys)}` : null;
  })();
  const relevanceFilter = relevance.length
    ? sql`(${relevance.map((name) => industryProfileCondition(name)).reduce((left, right) => sql`${left} OR ${right}`)})`
    : null;
  const topicFilter = relevanceFilter
    ? categoryFilter ? sql`AND (${categoryFilter} OR ${relevanceFilter})` : sql`AND ${relevanceFilter}`
    : categoryFilter ? sql`AND ${categoryFilter}` : sql``;

  // 事件级视图（MCP 列表用）：同一 fact_id 只出一条代表，并给同源同日批量常规漏洞设限额。
  // JSON 接口（/api/v1/items、同步）保持「每条公开报道都出」的既有口径，不打开这个开关。
  const eventLevel = query.eventLevel === true;
  // 一条事件只出一条：同一 fact_id 的多篇报道取「分最高、最新」的那篇作代表（没有 fact_id 的条目
  // 各自成行）。去重放在游标过滤之前，翻页时才不会把同一事件的另一篇报道当成新条目再发一次；
  // 窗口本身有上下界（24h/7d/…），去重只在这个窗口内排序。
  const factKey = sql`CASE WHEN p.fact_id IS NOT NULL THEN 'f' || p.fact_id::text ELSE 'a' || p.article_id END`;
  const windowSql = sql`AND ${sortCol} <= ${now} ${windowStart ? sql`AND ${sortCol} >= ${windowStart}` : sql``}`;
  const cursorSql = (after: { a: number; i: string } | null) => after
    ? sql`AND (${sortCol}, p.article_id) < (${new Date(after.a)}, ${after.i})`
    : sql``;
  const baseWhere = sql`${scope} ${topicFilter} ${publicMatchCondition(groups)} ${windowSql}`;

  // 事件级：先在窗口内选出每个事件的一行，再按游标分页。游标过滤必须排在去重之后，否则同一事件
  // 的另一篇报道会在下一页变成「新条目」。
  const eventPage = (db: Db, after: { a: number; i: string } | null, size: number) => db<(ApiItemRow & { sort_at: Date; source_id: string })[]>`
    WITH events AS MATERIALIZED (
      SELECT DISTINCT ON (${factKey}) p.article_id, ${sortCol} AS sort_at ${API_ITEM_FROM}
      WHERE ${baseWhere}
      ORDER BY ${factKey}, p.score DESC NULLS LAST, ${sortCol} DESC, p.article_id DESC
    ), page AS MATERIALIZED (
      SELECT article_id, sort_at FROM events
      ${after ? sql`WHERE (sort_at, article_id) < (${new Date(after.a)}, ${after.i})` : sql``}
      ORDER BY sort_at DESC, article_id DESC
      LIMIT ${size})
    SELECT ${API_ITEM_COLUMNS}, page.sort_at, p.source_id ${API_ITEM_FROM}
    JOIN page ON page.article_id = p.article_id
    ORDER BY page.sort_at DESC, page.article_id DESC`;

  // 逐条出：直接按索引顺序取，不去重、不排序整个窗口（公开 JSON 接口与同步的既有计划）。
  const plainPage = (db: Db, after: { a: number; i: string } | null, size: number) => db<(ApiItemRow & { sort_at: Date; source_id: string })[]>`
    SELECT ${API_ITEM_COLUMNS}, ${sortCol} AS sort_at, p.source_id ${API_ITEM_FROM}
    WHERE ${baseWhere} ${cursorSql(after)}
    ORDER BY ${sortCol} DESC, p.article_id DESC
    LIMIT ${size}`;

  const fetchBatch = (db: Db, after: { a: number; i: string } | null, size: number) =>
    eventLevel ? eventPage(db, after, size) : plainPage(db, after, size);

  const run = async (db: Db) => {
    // 折叠掉同源同日批量常规条目后一页可能凑不满，按游标继续往后取，最多三轮。
    let after = cursorAfter;
    let budget = new Map<string, number>();
    const items: Array<ApiItemRow & { sort_at: Date; source_id: string }> = [];
    let folded = 0;
    let hasMore = false;
    for (let round = 0; round < 3; round++) {
      const batch = await fetchBatch(db, after, query.limit + 1);
      if (!batch.length) {
        hasMore = false;
        break;
      }
      hasMore = batch.length > query.limit;
      const plan = eventLevel && !keywords ? planRoutineBatches(batch.map((row) => ({
        id: row.id, category: row.category, source_id: row.source_id, at: row.sort_at,
        score: row.score === null ? null : Number(row.score), text: `${row.title} ${row.summary ?? ""}`,
      })), budget) : null;
      if (plan) budget = plan.budget;
      for (let index = 0; index < batch.length; index++) {
        if (plan && !plan.keep[index]) {
          // 只数这一页真正越过的条目：排在最后一条之后的折叠留给下一页再说。
          if (items.length < query.limit) folded += 1;
          continue;
        }
        items.push(batch[index]!);
        if (items.length === query.limit) break;
      }
      const lastRow = batch[batch.length - 1]!;
      after = { a: lastRow.sort_at.getTime(), i: lastRow.id };
      if (items.length >= query.limit || !hasMore) break;
    }
    return { items, folded, hasMore };
  };

  const loaded = keywords ? await withSearchCapacity(run) : await run(sql);
  const page = loaded.items;
  const last = page[page.length - 1];
  return {
    schemaVersion: 1,
    query: {
      mode: query.mode, categories, window: query.window, q: query.q, by: query.by,
      ordering: query.by === "published" ? "publishedAtDesc" : "timelineDesc",
    },
    items: page.map(rowToV1),
    page: {
      count: page.length,
      hasMore: loaded.hasMore,
      nextCursor: loaded.hasMore && last ? encodeCursor("it3", { a: last.sort_at.getTime(), i: last.id, c: binding }) : null,
      ...(loaded.folded > 0 ? { folded: [{ kind: "routine-batch" as const, count: loaded.folded }] } : {}),
    },
  };
}

// Selected sync

export class SnapshotRequiredError extends Error {}

const SYNC_PREFIX = "ax2"; // signed; any older or edited watermark answers 409

const isWatermark = (value: number) => Number.isSafeInteger(value) && value >= 0;

let epochCache: string | null = null;

/** Ledger epoch: changes whenever the ledger is rebuilt (e.g. after an import), invalidating old watermarks. */
export async function ledgerEpoch(): Promise<string> {
  if (epochCache) return epochCache;
  const [row] = await sql<{ value: { epoch: string } }[]>`SELECT value FROM settings WHERE key = 'selected_ledger_epoch'`;
  if (row) return (epochCache = row.value.epoch);
  const epoch = newShortId(6);
  await sql`INSERT INTO settings (key, value) VALUES ('selected_ledger_epoch', ${sql.json({ epoch })}) ON CONFLICT (key) DO NOTHING`;
  const [again] = await sql<{ value: { epoch: string } }[]>`SELECT value FROM settings WHERE key = 'selected_ledger_epoch'`;
  return (epochCache = again!.value.epoch);
}

/** The ledger's latest sequence: a snapshot and a page of changes read up to it. */
export async function ledgerWatermark(): Promise<number> {
  const [row] = await sql<{ w: number }[]>`SELECT coalesce(max(seq), 0) AS w FROM selected_ledger`;
  return Number(row?.w ?? 0);
}

function minimalOf(item: V1ItemPayload) {
  return {
    id: item.id, title: item.title, source: item.source, publishedAt: item.publishedAt, discoveredAt: item.discoveredAt,
    category: item.category, score: item.score, selected: item.selected, links: { yuanjian: item.links.yuanjian },
  };
}

/** Rebuild the public shape and site-owned links when old ledger rows outlive a deployment URL. */
function publicLedgerItem(item: V1ItemPayload): V1ItemPayload {
  const yuanjian = itemUrl(item.id);
  return {
    id: item.id,
    title: item.title,
    originalTitle: item.originalTitle,
    summary: item.summary,
    source: { name: item.source.name },
    links: { yuanjian, original: item.links.original },
    publishedAt: item.publishedAt,
    discoveredAt: item.discoveredAt,
    category: item.category,
    score: item.score,
    selected: item.selected,
    reason: item.reason,
    attribution: { name: SITE.name, url: yuanjian },
  };
}

// Drop unused wide fields before crossing the database connection; minimalOf remains the output
// whitelist, preserving its omission of absent keys and all existing null values.
function ledgerPayload(minimal: boolean, payload = sql`payload`) {
  return minimal ? sql`(${payload} - ARRAY['originalTitle', 'summary', 'reason', 'attribution']::text[]) #- '{links,original}'` : payload;
}

export interface SnapshotQuery {
  fields?: "default" | "minimal";
  limit: number;
  page: string | null;
}

export async function selectedSnapshot(q: SnapshotQuery, now = new Date()) {
  const epoch = await ledgerEpoch();
  let fields = q.fields ?? "default";
  let w: number;
  let afterId = "";
  let asOf: string;
  if (q.page !== null) {
    // A page token that is broken, empty or from another snapshot (a rebuilt ledger) cannot continue
    // this snapshot: the client starts it over (409 snapshot_required).
    let p: { k: string; e: string; w: number; f: string; a: string; t: string };
    try {
      p = decodeSignedCursor(SYNC_PREFIX, q.page);
    } catch {
      throw new SnapshotRequiredError("unreadable snapshot page token");
    }
    if (p.k !== "page" || p.e !== epoch || (p.f !== "default" && p.f !== "minimal") || !isWatermark(p.w)
      || typeof p.a !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(p.a)
      || typeof p.t !== "string" || !Number.isFinite(Date.parse(p.t))) {
      throw new SnapshotRequiredError("page token does not match this snapshot");
    }
    // Tokens are opaque, not signed: a supplied watermark must not be ahead of the ledger.
    if (p.w > await ledgerWatermark()) throw new SnapshotRequiredError("page watermark is ahead of this ledger");
    // A readable token asked for with another projection is the request's mistake, not a lost snapshot.
    if (q.fields !== undefined && p.f !== q.fields) throw new InvalidCursorError("page token belongs to another projection");
    // Only the first page defaults to full fields; continuations inherit their original projection.
    fields = p.f;
    w = p.w;
    afterId = p.a;
    asOf = p.t;
  } else {
    w = await ledgerWatermark();
    asOf = now.toISOString();
  }
  // The set as of the watermark, less anything taken out of the selected set since (a withdrawal while
  // the client pages through the snapshot). Its remove still follows in changes, which the client
  // applies as a no-op.
  const rows = await sql<{ article_id: string; payload: V1ItemPayload }[]>`
    SELECT latest.article_id, ${ledgerPayload(fields === "minimal", sql`latest.payload`)} AS payload FROM (
      SELECT DISTINCT ON (article_id) article_id, op, payload FROM selected_ledger
      WHERE seq <= ${w} AND article_id > ${afterId}
      ORDER BY article_id, seq DESC
    ) latest
    JOIN selected_state st ON st.article_id = latest.article_id AND st.in_set
    WHERE latest.op = 'upsert'
    ORDER BY latest.article_id
    LIMIT ${q.limit + 1}`;
  const page = rows.slice(0, q.limit);
  const hasMore = rows.length > q.limit;
  const last = page[page.length - 1];
  return {
    schemaVersion: 1 as const,
    asOf,
    fields,
    cursor: encodeSignedCursor(SYNC_PREFIX, { k: "sync", e: epoch, w, f: fields }),
    count: page.length,
    hasMore,
    nextPage: hasMore && last ? encodeSignedCursor(SYNC_PREFIX, { k: "page", e: epoch, w, f: fields, a: last.article_id, t: asOf }) : null,
    items: page.map((r) => {
      const item = publicLedgerItem(r.payload);
      return fields === "minimal" ? minimalOf(item) : item;
    }),
  };
}

export async function selectedChanges(q: { cursor: string; limit: number }, now = new Date()) {
  const epoch = await ledgerEpoch();
  let c: { k: string; e: string; w: number; f: "default" | "minimal" };
  try {
    c = decodeSignedCursor(SYNC_PREFIX, q.cursor);
  } catch {
    throw new SnapshotRequiredError("unknown watermark");
  }
  if (c.k !== "sync" || c.e !== epoch || !isWatermark(c.w) || (c.f !== "default" && c.f !== "minimal")) {
    throw new SnapshotRequiredError("watermark from another ledger epoch or format");
  }
  const w = await ledgerWatermark();
  if (c.w > w) throw new SnapshotRequiredError("watermark is ahead of this ledger");
  // An offline client's old watermark must not redistribute content withdrawn since the upsert.
  // Keep every sequence (as a removal) so even a one-entry page advances without exposing it.
  const rows = await sql<{ seq: number; article_id: string; op: "upsert" | "remove"; changed_at: Date; payload: V1ItemPayload | null }[]>`
    SELECT l.seq, l.article_id, CASE WHEN p.article_id IS NULL THEN 'remove' ELSE l.op END AS op, l.changed_at,
      CASE WHEN p.article_id IS NOT NULL THEN ${ledgerPayload(c.f === "minimal", sql`l.payload`)} END AS payload
    FROM selected_ledger l LEFT JOIN publications p ON p.article_id = l.article_id AND ${listedCondition(now)}
    WHERE l.seq > ${c.w} AND l.seq <= ${w}
    ORDER BY l.seq LIMIT ${q.limit + 1}`;
  const page = rows.slice(0, q.limit);
  const hasMore = rows.length > q.limit;
  const nextW = page.length ? page[page.length - 1]!.seq : Math.max(c.w, 0);
  return {
    schemaVersion: 1 as const,
    fields: c.f,
    cursor: encodeSignedCursor(SYNC_PREFIX, { k: "sync", e: epoch, w: nextW, f: c.f }),
    count: page.length,
    hasMore,
    changes: page.map((r) =>
      r.op === "remove"
        ? { op: "remove" as const, changedAt: r.changed_at.toISOString(), id: r.article_id }
        : (() => {
          const item = publicLedgerItem(r.payload!);
          return { op: "upsert" as const, changedAt: r.changed_at.toISOString(), item: c.f === "minimal" ? minimalOf(item) : item };
        })(),
    ),
  };
}
