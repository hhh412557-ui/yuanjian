// Public pool (/all) with numeric pages, and search in its two orderings.
import type { PoolResponse, TimelineFilters } from "@yuanjian/contracts/site";
import { beijingDate, beijingMidnight } from "@yuanjian/contracts/time";
import { one, sql, withCustomPlans, type Db } from "../db.ts";
import { cachedByKey, sharedSearch } from "../lib/cache.ts";
import {
  categoryCondition, channelCondition, ITEM_COLUMNS, ITEM_FROM, listRankOrder, seatHolders, tagCondition, toFeedItemSummary,
  type ItemRow,
} from "./items.ts";
import { boardSourceCondition } from "./boards.ts";
import { listedCondition } from "./scope.ts";
import { TOPICS } from "./topics.ts";

export const POOL_PAGE_SIZE = 40;
export const POOL_MAX_PAGES = 50;

export class SearchBusyError extends Error {
  readonly retryAfter: number;
  constructor(retryAfter: number) {
    super("search capacity exhausted");
    this.retryAfter = retryAfter;
  }
}

// Search capacity guard: bounded concurrency with a short queue. Overflow answers 503 + Retry-After
// instead of letting machine traffic drag list browsing down.
const MAX_CONCURRENT_SEARCHES = 4;
const MAX_QUEUED_SEARCHES = 8;
let running = 0;
const waiters: Array<() => void> = [];

export async function withSearchCapacity<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_SEARCHES) {
    if (waiters.length >= MAX_QUEUED_SEARCHES) throw new SearchBusyError(5);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = waiters.indexOf(go);
        if (i >= 0) waiters.splice(i, 1);
        reject(new SearchBusyError(5));
      }, 3000);
      const go = () => {
        clearTimeout(timer);
        resolve();
      };
      waiters.push(go);
    });
  }
  running += 1;
  try {
    return await withCustomPlans(fn);
  } finally {
    running -= 1;
    waiters.shift()?.();
  }
}

/**
 * 安全/AI 领域里同一件事的常见叫法。组内是「或」（命中任一种写法即可），组间仍是「与」：
 * 搜「AI安全」既命中写「AI 安全」的，也命中写「大模型安全」的，但不会把只讲 AI、不讲安全的拉进来。
 * 只收真正通用的叫法；专有名词（DeepSeek、CVE 编号）不挂组，保持精确。实体自己的别名不写在这里，
 * 由 entity_profiles 的 aliases 在查询时展开（见 expandSynonyms）。
 */
const SYNONYMS: readonly (readonly string[])[] = [
  ["ai", "大模型", "llm", "智能体", "agent"],
  ["越狱", "绕过防护", "提示注入", "jailbreak"],
  ["勒索", "ransomware", "勒索软件", "勒索病毒"],
  // 漏洞与攻击的常见同义写法。
  ["零日", "zero-day", "0day"],
  ["供应链攻击", "supply chain attack", "供应链投毒"],
  ["远程代码执行", "rce", "remote code execution"],
  ["拒绝服务", "ddos", "denial of service"],
  ["钓鱼", "phishing", "钓鱼邮件"],
  ["僵尸网络", "botnet"],
  ["后门", "backdoor"],
  ["提权", "privilege escalation"],
  ["数据泄露", "data breach", "数据泄漏", "信息泄露"],
  // AI 侧的口径。
  ["多模态", "multimodal"],
  ["微调", "fine-tuning", "finetune"],
  ["推理", "inference"],
];

/** 中文复合词常见的尾巴：切掉它，剩下的仍是一个可检索的词。 */
const CJK_TAILS = ["安全", "漏洞", "攻击", "事件", "治理", "监管", "法规", "政策", "风险", "合规", "威胁", "防御"];
/** 中文复合词常见的词头（含同义词组里的写法，避免组名被拆散）。 */
const CJK_HEADS = ["大模型", "模型安全", "网络安全", "数据安全", "人工智能", "生成式", "开源模型", "提示注入", "智能体", "勒索软件", "勒索病毒", "供应链攻击", "远程代码执行", "拒绝服务", "数据泄露", "钓鱼邮件", "僵尸网络"];

const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const ASCII_RUN = /[a-z0-9]/;
/** 编号/版本号：CVE-2026-145693、GPT-6.2、gpt-4o-mini 整段保留。 */
const SEGMENT = /[a-z0-9]+(?:[._-][a-z0-9]+)*|[\u3400-\u9fff]+/g;

const MAX_GROUPS = 6;

/** 「大模型安全」→ 大模型 + 安全；「元宇宙监管」→ 元宇宙 + 监管。没有可拆的词就原样返回。 */
function splitCjk(token: string): string[] {
  // 本身就是一个完整的主题词（网络安全、数据安全、大模型…）时不拆：拆开只会把「网络」和「安全」
  // 分别放行，把无关条目也带进来。
  if (CJK_HEADS.includes(token) || SYNONYMS.some((group) => group.includes(token))) return [token];
  const head = CJK_HEADS.find((h) => token.startsWith(h) && token.length > h.length);
  if (head) return [head, ...splitCjk(token.slice(head.length))];
  const tail = CJK_TAILS.find((t) => token.endsWith(t) && token.length > t.length + 1);
  if (tail) return [...splitCjk(token.slice(0, -tail.length)), tail];
  return [token];
}

/** 一段文字切成可检索的词：中文按复合词拆，中英混写按字符类别断开，其余原样。 */
function segmentsOf(token: string): string[] {
  if (!CJK_RUN.test(token)) return [token];
  const runs = ASCII_RUN.test(token) ? (token.match(SEGMENT) ?? [token]) : [token];
  return runs.flatMap((run) => (CJK_RUN.test(run) ? splitCjk(run) : [run]));
}

/** 一个词的同义词组；专有名词只有它自己。中文按包含关系认组（「反勒索」也算勒索）。 */
function synonymsOf(term: string): readonly string[] {
  const exact = SYNONYMS.find((group) => group.includes(term));
  if (exact) return exact;
  if (!CJK_RUN.test(term)) return [term];
  return SYNONYMS.find((group) => group.some((alias) => alias.length >= 2 && CJK_RUN.test(alias) && term.includes(alias))) ?? [term];
}

const escapeLike = (term: string) => term.replace(/[\\%_]/g, (m) => `\\${m}`);

/**
 * 机构名的通用后缀：库里一条事实写「国家电网有限公司」，另一条写「国家电网」，检索时写全称就漏。
 * 去掉法律后缀后的主体（≥2 字）一起放进同一组「或」，中文机构名不用另建别名表。
 */
const LEGAL_SUFFIX = /(?:股份有限公司|有限责任公司|有限公司|公司|集团)$/u;

export function nameVariants(term: string): string[] {
  if (!CJK_RUN.test(term)) return [];
  const stem = term.replace(LEGAL_SUFFIX, "").trim();
  return stem.length >= 2 && stem !== term ? [stem] : [];
}

/**
 * 检索词组：外层是必须同时命中的组（空白分隔、复合词拆开的各段），内层是同一条目的不同叫法。
 * LIKE 元字符在这里统一转义，拼 SQL 的一方直接当字面量用。
 */
export function searchGroups(q: string): string[][] {
  const groups: string[][] = [];
  for (const token of q.toLowerCase().split(/\s+/).map((t) => t.trim()).filter(Boolean)) {
    for (const segment of segmentsOf(token)) {
      const group = [...new Set([...synonymsOf(segment), ...nameVariants(segment)])];
      if (groups.some((seen) => seen[0] === group[0])) continue;
      groups.push(group);
      if (groups.length === MAX_GROUPS) return groups.map((g) => g.map(escapeLike));
    }
  }
  return groups.map((g) => g.map(escapeLike));
}

/** 所有叫法摊平：只用于相关度打分，判断是否命中要用组（searchGroups）。 */
export function searchTerms(q: string): string[] {
  return [...new Set(searchGroups(q).flat())];
}

const unescapeLike = (term: string) => term.replace(/\\([\\%_])/g, "$1");

/**
 * 实体名与别名的索引：一次读全表（八百多个实体，每个都带别名），进程内缓存一分钟。
 * 搜索时用它把「官方全称」「中文名」换成同一实体的其他叫法。
 */
const entityAliases = cachedByKey<void, Map<string, string[]>>(
  () => "entity-aliases",
  async () => {
    const rows = await sql<{ name: string; aliases: string[] | null }[]>`
      SELECT name, aliases FROM entity_profiles WHERE merged_into IS NULL`;
    const index = new Map<string, string[]>();
    for (const row of rows) {
      const names = new Set([row.name, ...(row.aliases ?? [])]
        .map((name) => name.trim().toLowerCase())
        .filter((name) => name.length >= 2));
      // 同一个写法可能被两个实体共用（「中国」），两边的别名都算数。
      for (const key of names) index.set(key, [...new Set([...(index.get(key) ?? []), ...names])]);
    }
    return index;
  },
  { freshMs: 60_000, maxStaleMs: 300_000, maxKeys: 1 },
);

/**
 * 把每个检索词换成它所属实体的全部叫法（仍在组内「或」）。实测：`字节跳动` 7 条、`ByteDance` 0 条；
 * `国家电网` 1 条、`国家电网公司` 0 条——库里明明有，换个叫法就搜不到。别名只补召回，精确词（DeepSeek、
 * CVE 编号）不在实体表里，不受影响。
 */
export function applyEntityAliases(groups: readonly string[][], index: ReadonlyMap<string, readonly string[]>): string[][] {
  if (!groups.length || index.size === 0) return groups.map((group) => [...group]);
  return groups.map((group) => {
    const aliases = index.get(unescapeLike(group[0]!));
    if (!aliases?.length) return [...group];
    const merged = new Set(group);
    // 组内最多再补 6 个叫法：再多也换不来召回，只会把 SQL 撑长。
    for (const alias of aliases.slice(0, 6)) merged.add(escapeLike(alias));
    return [...merged];
  });
}

/** 带缓存的版本：读不到实体表就用原样的组，搜索不因为这一步失败。 */
export async function expandSynonyms(groups: readonly string[][]): Promise<string[][]> {
  if (!groups.length) return groups.map((group) => [...group]);
  try {
    return applyEntityAliases(groups, await entityAliases());
  } catch {
    return groups.map((group) => [...group]);
  }
}

/** 组内任意一种叫法命中这一列。 */
function anyLike(column: ReturnType<typeof sql>, group: readonly string[]) {
  return group.map((t) => sql`${column} LIKE ${"%" + t + "%"}`).reduce((left, right) => sql`${left} OR ${right}`);
}

/** 默认搜索：subject、标题或摘要命中（search_text），从新到旧。组间按「与」拼接。 */
export function directMatchCondition(groups: readonly string[][]) {
  if (groups.length === 0) return sql``;
  return groups.reduce((acc, group) => sql`${acc} AND (${anyLike(sql`p.search_text`, group)})`, sql``);
}

const normalizeAlias = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The company a whole query names: a company topic's slug, full name,
 * each part of "OpenAI / ChatGPT" and its other names. Then the search also takes the articles about
 * that company (their subject tag), so "claude" finds Anthropic's news that never writes the word.
 * Only the whole query counts: "deepseek v4" stays a text search, not all of DeepSeek.
 */
function queryEntityTag(q: string): string | null {
  const want = normalizeAlias(q);
  if (!want) return null;
  const topic = TOPICS.find((t) => t.entityId && t.aliases.some((a) => normalizeAlias(a) === want));
  return topic ? `entity:${topic.entityId}` : null;
}

/**
 * The public APIs' q (v1 and MCP): every term matches the subject, title or summary, or the start of a
 * body whose full text may be shown, as the API documents it ("title / Chinese title / Chinese summary
 * / body"). Results stay in time order.
 */
export function publicMatchCondition(groups: readonly string[][]) {
  if (groups.length === 0) return sql``;
  // Keep the body lookup correlated to the time-ordered candidates. Without OFFSET 0, PostgreSQL
  // may hash every matching body in pool_search before serving even the first 40 recent items.
  return groups.reduce(
    (acc, group) => sql`${acc} AND (${anyLike(sql`p.search_text`, group)} OR EXISTS (
      SELECT 1 FROM pool_search ps WHERE ps.article_id = p.article_id AND (${anyLike(sql`ps.body`, group)}) OFFSET 0))`,
    sql``,
  );
}

/**
 * A partner-fed board stays out of the general list: its items arrive in batches without the scorer, so
 * showing them in 「全部」 would push a whole day's news off the page (boards.ts). Its own category page
 * and topic page list it as usual; a category or tag filter, and a search, show it too.
 */
function listedBoardCondition(f: Pick<TimelineFilters, "category" | "tag">, searching: boolean) {
  return searching ? sql`` : boardSourceCondition(f);
}

/** The listed items under the filters, up to the pages the pool offers. */
async function listedCount(f: TimelineFilters, now: Date): Promise<number> {
  return Number(one(await sql<{ n: number }[]>`
    SELECT count(*) AS n FROM (SELECT 1 FROM publications p WHERE ${listedCondition(now)}
      ${channelCondition(f.channel)} ${categoryCondition(f.category)} ${tagCondition(f.tag)}
      ${boardSourceCondition(f)} LIMIT ${POOL_MAX_PAGES * POOL_PAGE_SIZE}) t`).n);
}

/** Without a search the total only sets the page count: it is reused for 30 seconds per filter. */
const poolTotal = cachedByKey((f: TimelineFilters) => JSON.stringify([f.channel, f.category, f.tag]), (f) => listedCount(f, new Date()), { freshMs: 30_000, maxStaleMs: 30_000, maxKeys: 200 });

export interface PoolQuery extends TimelineFilters {
  q?: string | null;
  tab?: "time" | "relevance";
  page?: number;
  now?: Date;
}

// Identical searches share their read before taking search capacity.
const searchPool = sharedSearch(
  (q: PoolQuery) => JSON.stringify([q.channel, q.category, q.tag, q.q, q.tab, q.page]),
  queryPool, (q) => !!q.q?.trim(),
);

export function loadPool(query: PoolQuery): Promise<PoolResponse> {
  return searchPool(query, query.now);
}

async function queryPool(query: PoolQuery, now: Date): Promise<PoolResponse> {
  const page = Math.min(Math.max(query.page ?? 1, 1), POOL_MAX_PAGES);
  const q = query.q?.trim() || null;
  const tab = q && query.tab === "relevance" ? "relevance" : "time";
  const groups = q ? await expandSynonyms(searchGroups(q)) : [];
  // 同义词只用于打分（命中任一种叫法都加分）；是否命中由组决定。
  const terms = q ? searchTerms(q) : [];
  const entityTag = q ? queryEntityTag(q) : null;
  const filters = sql`${channelCondition(query.channel)} ${categoryCondition(query.category)} ${tagCondition(query.tag)}`;
  const board = listedBoardCondition(query, !!q);
  const offset = (page - 1) * POOL_PAGE_SIZE;
  const cap = POOL_MAX_PAGES * POOL_PAGE_SIZE;

  // Searches go through pool_search (eligible items only): trigram indexes for longer terms, a small
  // table to scan for one- and two-character ones.
  const matchOrSubject = (text: ReturnType<typeof directMatchCondition>) => (entityTag ? sql`AND (p.tags @> ${[entityTag]}::text[] OR (TRUE ${text}))` : text);
  const like = (col: ReturnType<typeof sql>, t: string) => sql`${col} LIKE ${"%" + t + "%"}`;
  const run = async (db: Db) => {
    if (!q) {
      // Page ids from the timeline index first, then the joins for those rows only. The website's own
      // order (day, category weight, time) decides which rows the page holds (items.ts listRankOrder).
      const rows = await db<ItemRow[]>`
        WITH page AS (
          SELECT p.article_id FROM publications p WHERE ${listedCondition(now)} ${filters} ${board}
          ORDER BY ${listRankOrder(sql`p.timeline_at`, sql`p.category`, sql`p.article_id`)} LIMIT ${POOL_PAGE_SIZE} OFFSET ${offset})
        SELECT ${ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id IN (SELECT article_id FROM page)
        ORDER BY ${listRankOrder(sql`p.timeline_at`, sql`p.category`, sql`p.article_id`)}`;
      // A fixed clock (tests, replays) never shares cached totals.
      return { rows, total: query.now ? await listedCount(query, now) : await poolTotal(query) };
    }
    if (tab === "relevance") {
      // Rank narrow rows first: no article bodies or translations enter the sort/count. The public
      // total stops at 2,000, even though ranking must consider every matching item.
      // For an unfiltered trigram search, match each indexed field separately. OR across fields
      // can make PostgreSQL scan every toasted body instead. Keep other searches inline so short
      // terms, additional terms and selective publication filters retain their existing plans.
      const splitFields = groups.length === 1 && groups[0]!.length === 1 && /[\p{L}\p{N}]{3}/u.test(groups[0]![0]!)
        && (!query.channel || query.channel === "all") && !query.category && !query.tag;
      const partScore = terms.reduce(
        (acc, t) => sql`${acc} + (CASE WHEN ${like(sql`ps.direct`, t)} THEN 3 ELSE 0 END) + (CASE WHEN ${like(sql`ps.body`, t)} THEN 1 ELSE 0 END)`,
        sql`0`,
      );
      const titleScore = terms.reduce((acc, t) => sql`${acc} + (CASE WHEN ${like(sql`lower(p.title)`, t)} THEN 6 ELSE 0 END)`, sql`0`);
      const anyMatch = groups.reduce(
        (acc, group) => sql`${acc} AND (${group.map((t) => sql`(${like(sql`ps.direct`, t)} OR ${like(sql`ps.body`, t)})`).reduce((left, right) => sql`${left} OR ${right}`)})`,
        sql`TRUE`,
      );
      const matches = splitFields ? sql`
        SELECT coalesce(d.article_id, b.article_id) AS article_id,
          (CASE WHEN d.article_id IS NOT NULL THEN 3 ELSE 0 END) + (CASE WHEN b.article_id IS NOT NULL THEN 1 ELSE 0 END) AS part
        FROM (SELECT article_id FROM pool_search WHERE direct LIKE ${"%" + groups[0]![0]! + "%"}) d
        FULL JOIN (SELECT article_id FROM pool_search WHERE body LIKE ${"%" + groups[0]![0]! + "%"}) b ON b.article_id = d.article_id`
        : sql`SELECT ps.article_id, (${partScore}) AS part FROM pool_search ps WHERE ${anyMatch}`;
      type RankedRow = Omit<ItemRow, "id"> & { id: string | null; rel: number; total: number };
      // A query naming a company also takes the articles about it, ranked first.
      const scored = entityTag ? sql`
          SELECT p.article_id, p.timeline_at, max(matches.part) + (${titleScore}) + (CASE WHEN p.tags @> ${[entityTag]}::text[] THEN 10 ELSE 0 END) AS rel
          FROM (SELECT article_id, part FROM matches UNION ALL SELECT article_id, 0 FROM publications WHERE tags @> ${[entityTag]}::text[]) matches
          JOIN publications p ON p.article_id = matches.article_id
          WHERE ${listedCondition(now)} ${filters}
          GROUP BY p.article_id, p.timeline_at, p.title, p.tags` : sql`
          SELECT p.article_id, p.timeline_at, matches.part + (${titleScore}) AS rel
          FROM matches JOIN publications p ON p.article_id = matches.article_id JOIN sources s ON s.id = p.source_id
          WHERE ${listedCondition(now)} ${filters}`;
      const result = await db<RankedRow[]>`
        WITH matches AS ${splitFields ? sql`MATERIALIZED` : sql`NOT MATERIALIZED`} (${matches}), scored AS MATERIALIZED (${scored}
        ), page AS MATERIALIZED (
          SELECT article_id, rel FROM scored ORDER BY rel DESC, timeline_at DESC, article_id DESC
          LIMIT ${POOL_PAGE_SIZE} OFFSET ${offset}
        ), total AS (SELECT count(*) AS n FROM (SELECT 1 FROM scored LIMIT ${cap}) capped)
        SELECT hydrated.*, total.n AS total FROM total LEFT JOIN LATERAL (
          SELECT ${ITEM_COLUMNS}, page.rel ${ITEM_FROM} JOIN page ON page.article_id = p.article_id
        ) hydrated ON true ORDER BY hydrated.rel DESC, hydrated.timeline_at DESC, hydrated.id DESC`;
      const rows = result.filter((r): r is ItemRow & { rel: number; total: number } => r.id !== null);
      return { rows, total: Number(result[0]!.total) };
    }
    // Default search: newest first straight from the timeline index; the total from the pool's
    // search rows, where one- and two-character terms scan a small table instead of every item.
    const rows = await db<ItemRow[]>`
      WITH page AS (
        SELECT p.article_id FROM publications p WHERE ${listedCondition(now)} ${filters} ${matchOrSubject(directMatchCondition(groups))}
        ORDER BY p.timeline_at DESC, p.article_id DESC LIMIT ${POOL_PAGE_SIZE} OFFSET ${offset})
      SELECT ${ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id IN (SELECT article_id FROM page)
      ORDER BY p.timeline_at DESC, p.article_id DESC`;
    const direct = groups.reduce(
      (acc, group) => sql`${acc} AND (${group.map((t) => like(sql`ps.direct`, t)).reduce((left, right) => sql`${left} OR ${right}`)})`,
      sql``,
    );
    const { n } = one(await db<{ n: number }[]>`
      SELECT count(*) AS n FROM (SELECT 1 FROM pool_search ps JOIN publications p ON p.article_id = ps.article_id
        WHERE ${listedCondition(now)} ${filters} ${matchOrSubject(direct)} LIMIT ${cap}) t`);
    return { rows, total: Number(n) };
  };

  const { rows, total } = q ? await withSearchCapacity(run) : await run(sql);
  const today = beijingDate(now);
  const meta = one(await sql<{ today_count: number; updated_at: Date | null }[]>`
    SELECT (SELECT count(*) FROM publications p
      WHERE ${listedCondition(now)} AND p.timeline_at >= ${beijingMidnight(today)} ${filters} ${board}) AS today_count,
      (SELECT max(p.updated_at) FROM publications p WHERE p.eligible) AS updated_at`);

  const holders = await seatHolders(rows, now);
  return {
    filters: { channel: query.channel, category: query.category, tag: query.tag, q, tab },
    items: rows.map((r) => (holders.has(r.id) ? { ...toFeedItemSummary(r), reason: null, sameEvent: holders.get(r.id)! } : toFeedItemSummary(r))),
    page,
    pageCount: Math.min(POOL_MAX_PAGES, Math.max(1, Math.ceil(total / POOL_PAGE_SIZE))),
    total,
    todayCount: Number(meta.today_count),
    freshness: (meta.updated_at ?? now).toISOString(),
  };
}
