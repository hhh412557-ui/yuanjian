// 主体归一化（PRD §5.2）：预设主体与抽取主体的唯一落库口。
//
// 两类来源汇进同一张 entity_profiles：
//   · 预设主体——`industry/taxonomy.ts` 的 ENTITIES（AI 厂商、监管机构、石化头部企业…），
//     `syncTaxonomyEntities` 幂等写入 `source = 'taxonomy'`；seed 每次 up 都跑一遍，新加的公司
//     不必等有新报道才出现在榜上。
//   · 抽取主体——监控抽取（monitor_facts.entities）与分析的 subjects，按 slug 归一到同一行，
//     `source = 'extracted'`。
//
// 四条不写进代码就会踩的坑：
//   1) 归并要穿到底：后台把 A 并进 B、B 又并进 C 之后，新写进来的 A 必须落到 C。`merged_into`
//      是一条链，写入前用 `finalSlug` 一路穿到链尾。环或超长链是坏数据：宁可让这次写入失败，
//      也不能把中间那个节点当成终点写下去——那会造出一个永远指不回主页面、又删不掉的分叉。
//   2) 别名不是装饰：合并时把被并主体的名字与别名并进目标，之后同一实体无论从哪个写法进来都认得。
//   3) 一篇文章的主体是一份投影：重跑分析或重抽监控后，先清空这篇文章的行再写当前这份，
//      否则改判过的旧主体会永远留在时间轴上。
//   4) 写一篇文章之前先拿文章行锁（与 publish.ts 同一把）：抽取与发布各自持有一份主体快照，
//      不串行的话，后提交的那一次会把对方刚写的主体整篇覆盖回旧的。
//
// 只写 entity_profiles / article_entities：公开读取在 publication/entities.ts，页面自己不算主体。
import { ENTITIES } from "@yuanjian/industry/taxonomy";
import { isMonitorEntityType } from "@yuanjian/industry/monitors";
import { isEntitySlug, type EntityType } from "@yuanjian/contracts/site";
import { audit } from "../audit.ts";
import { sql, type Db } from "../db.ts";

/** 归并链最长走这么多跳；比这更长的链是坏数据，写入与合并都拒绝（见 `EntityChainError`）。 */
const MAX_MERGE_HOPS = 32;

/** 归并链坏了（成环或长过上限）：这是数据问题，不能靠截断蒙混过去。 */
export class EntityChainError extends Error {
  code = "entity_chain";
}

/**
 * taxonomy 的 ENTITIES 没有类型列，只有 id 与名字。这里按 id 的形状给它分类一次：
 * 官方机构用国家或组织前缀（`us-cbp`、`eu-taxud`、`cn-gss`），再加几个没有前缀的监管与标准机构。
 * 其余（公司、媒体、研究机构）都算企业；分类只需要「读者在榜上按类筛」这一件事，不必更细。
 */
const AGENCY_IDS = new Set([
  "miit", "cac", "cncert", "cnvd", "nvd", "cisa", "wco", "wto", "eec",
]);
const AGENCY_PREFIXES = ["us-", "eu-", "cn-", "jp-", "sg-", "za-", "id-", "th-", "rs-"];

export function taxonomyEntityType(id: string): EntityType {
  return AGENCY_IDS.has(id) || AGENCY_PREFIXES.some((prefix) => id.startsWith(prefix)) ? "agency" : "company";
}

/** 一条待写入的主体：归一化前的 slug、展示名与类型。 */
export interface EntityDraft {
  slug: string;
  name: string;
  type: EntityType;
  /** 它在文章里的角色：`subject`（分析给出的主体），或监控域键（`ransomware` / `customs`）。 */
  role: string | null;
  /** 抽取没有给出置信度就不写 null，不补一个看起来精确的数。 */
  confidence: number | null;
}

/** 监控抽取落库的实体形状（monitor_facts.entities 的一行）。 */
export interface MonitoredEntity {
  name: string;
  type: string;
  slug: string;
}

/**
 * 同步 taxonomy 的预设主体。幂等：已经有的行一个字段都不改（后台手工调过的名字与别名不被覆盖）。
 * 返回新插入的条数。
 */
export async function syncTaxonomyEntities(db: Db = sql): Promise<number> {
  const rows = Object.entries(ENTITIES).map(([slug, entity]) => ({
    slug,
    name: entity.name,
    entity_type: taxonomyEntityType(slug),
    aliases: [...new Set([slug, entity.name, ...entity.aliases, ...(entity.otherNames ?? [])])],
    source: "taxonomy",
  }));
  if (rows.length === 0) return 0;
  const inserted = await db`
    INSERT INTO entity_profiles (slug, name, entity_type, aliases, source)
    SELECT slug, name, entity_type, aliases, source
    FROM jsonb_to_recordset(${db.json(rows as never)}::jsonb) AS x(slug text, name text, entity_type text, aliases text[], source text)
    ON CONFLICT (slug) DO NOTHING
    RETURNING slug`;
  return inserted.length;
}

/** 归并链：`slug → merged_into`，一次读全表（这张表是一份人工维护的名单，规模在千行以内）。 */
async function mergeChain(db: Db): Promise<Map<string, string>> {
  const rows = await db<{ slug: string; merged_into: string }[]>`
    SELECT slug, merged_into FROM entity_profiles WHERE merged_into IS NOT NULL`;
  return new Map(rows.map((row) => [row.slug, row.merged_into]));
}

/**
 * 一个 slug 最终落在哪个主体上：沿 `merged_into` 走到链尾。
 *
 * 走到环上、或者跳数超过上限，都抛 `EntityChainError`，不返回中途那个节点：把中间节点当终点
 * 写进 article_entities，会让一批条目挂在一个既不是主页面、也没有人会再合并的主体上。
 * 读取侧（publication/entities.ts）另有自己的上限与 404：页面宁可说「没有这个主体」，
 * 也不该因为一条坏数据空转。
 */
export function finalSlug(slug: string, chain: ReadonlyMap<string, string>): string {
  let current = slug;
  const seen = new Set([current]);
  for (let hop = 0; hop < MAX_MERGE_HOPS; hop++) {
    const next = chain.get(current);
    if (!next) return current;
    if (seen.has(next)) throw new EntityChainError(`entity merge chain loops at ${next} (from ${slug})`);
    seen.add(next);
    current = next;
  }
  throw new EntityChainError(`entity merge chain from ${slug} is longer than ${MAX_MERGE_HOPS} hops`);
}

/**
 * 文章级行锁：发布（publish.ts）、监控抽取与主体回填写同一篇之前都先拿这一把。同一个事务里
 * 重复获取同一行的 FOR UPDATE 是幂等的，所以发布路径已经持有它时这里等于空操作。
 */
export async function lockArticle(db: Db, articleId: string): Promise<void> {
  await db`SELECT id FROM articles WHERE id = ${articleId} FOR UPDATE`;
}

async function subjectsOf(db: Db, articleId: string): Promise<string[]> {
  const [row] = await db<{ subjects: string[] | null }[]>`
    SELECT subjects FROM analyses WHERE article_id = ${articleId} ORDER BY input_revision DESC, id DESC LIMIT 1`;
  return row?.subjects ?? [];
}

async function monitoredOf(db: Db, articleId: string): Promise<{ monitor: string; entities: MonitoredEntity[] } | null> {
  const [row] = await db<{ monitor_key: string; entities: unknown }[]>`
    SELECT monitor_key, entities FROM monitor_facts WHERE article_id = ${articleId}`;
  if (!row) return null;
  return { monitor: row.monitor_key, entities: Array.isArray(row.entities) ? (row.entities as MonitoredEntity[]) : [] };
}

/**
 * 把一篇文章的主体写进 entity_profiles 与 article_entities。
 *
 * `subjects` / `monitored` 给了就不回表（发布与抽取刚拿到这两份数据）；给 `null` 表示「这篇没有」，
 * 不传才是「自己去读」。列出来的主体先过一遍清洗：slugs 走形状检查、类型必须在六类里，
 * 同一篇文章里落到同一个主体上的两条只留一条。
 */
export async function syncArticleEntities(
  articleId: string,
  opts: { subjects?: readonly string[] | null; monitored?: readonly MonitoredEntity[] | null; db?: Db } = {},
): Promise<number> {
  const db = opts.db ?? sql;
  // 第一句就是文章行锁：调用方通常已在自己的事务里（发布、抽取、回填），这里保证任何入口
  // 都不会在没锁的情况下整篇重写这份投影。
  await lockArticle(db, articleId);
  const subjects = opts.subjects === undefined ? await subjectsOf(db, articleId) : (opts.subjects ?? []);
  const monitored = opts.monitored === undefined ? await monitoredOf(db, articleId) : { monitor: "monitor", entities: (opts.monitored ?? []) as MonitoredEntity[] };

  const drafts: EntityDraft[] = [];
  for (const subject of subjects) {
    const key = subject.trim().toLowerCase();
    const entity = ENTITIES[key];
    // 分析的 subjects 本来就只收 taxonomy 里的 id；这里再挡一次，免得旧数据带进一个空壳主体。
    if (!entity || !isEntitySlug(key)) continue;
    drafts.push({ slug: key, name: entity.name, type: taxonomyEntityType(key), role: "subject", confidence: null });
  }
  for (const entity of monitored?.entities ?? []) {
    const slug = typeof entity?.slug === "string" ? entity.slug.trim().toLowerCase() : "";
    const name = typeof entity?.name === "string" ? entity.name.trim() : "";
    if (!isEntitySlug(slug) || !name || !isMonitorEntityType(entity.type)) continue;
    drafts.push({ slug, name: name.slice(0, 80), type: entity.type, role: monitored?.monitor ?? null, confidence: null });
  }

  const chain = await mergeChain(db);
  const resolved = drafts.map((draft) => ({ ...draft, slug: finalSlug(draft.slug, chain) }));
  // 同一篇文章里两个写法落到同一个主体：保留先出现的那一条（分析主体优先于监控主体）。
  const unique = new Map<string, EntityDraft>();
  for (const draft of resolved) if (!unique.has(draft.slug)) unique.set(draft.slug, draft);

  if (unique.size > 0) {
    const profiles = [...unique.values()].map((draft) => ({
      slug: draft.slug, name: draft.name, entity_type: draft.type, aliases: [draft.name],
      source: draft.role === "subject" ? "taxonomy" : "extracted",
    }));
    await db`
      INSERT INTO entity_profiles (slug, name, entity_type, aliases, source)
      SELECT slug, name, entity_type, aliases, source
      FROM jsonb_to_recordset(${db.json(profiles as never)}::jsonb) AS x(slug text, name text, entity_type text, aliases text[], source text)
      ON CONFLICT (slug) DO NOTHING`;
  }

  // 这份投影跟着文章走：重跑之后旧主体不该留在时间轴上。
  await db`DELETE FROM article_entities WHERE article_id = ${articleId}`;
  if (unique.size === 0) return 0;
  const rows = [...unique.values()].map((draft) => ({
    article_id: articleId, entity_slug: draft.slug, role: draft.role, confidence: draft.confidence,
  }));
  const written = await db`
    INSERT INTO article_entities (article_id, entity_slug, role, confidence)
    SELECT article_id, entity_slug, role, confidence
    FROM jsonb_to_recordset(${db.json(rows as never)}::jsonb) AS x(article_id text, entity_slug text, role text, confidence numeric)
    ON CONFLICT (article_id, entity_slug) DO NOTHING
    RETURNING entity_slug`;
  return written.length;
}

export interface MergeResult {
  from: string;
  into: string;
  /** 迁移到目标主体的 article_entities 行数。 */
  moved: number;
  aliases: string[];
}

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 400 });
}

/** 别名去重（保持顺序、忽略大小写与首尾空白）。 */
function uniqueAliases(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const alias = String(value ?? "").trim();
    const key = alias.toLowerCase();
    if (!alias || seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
  }
  return out;
}

/**
 * 后台的主体别名合并：把 `fromSlug` 并进 `toSlug`。
 *
 * 一次事务里做四件事——写 `merged_into`、把被并主体的名字与别名并入目标、把 article_entities
 * 的引用搬到目标、记一条审计。防自合并与防环：目标是 `fromSlug` 自己、或目标最终落在 `fromSlug`
 * 上，都会造出一个读不出主页面的环，直接 400。主体不存在返回 null（路由据此 404）。
 */
export async function mergeEntityProfiles(
  fromSlug: string,
  toSlug: string,
  meta: { actor: string; reason?: string | null; requestId?: string | null },
): Promise<MergeResult | null> {
  const from = fromSlug.trim().toLowerCase();
  const to = toSlug.trim().toLowerCase();
  if (!isEntitySlug(from) || !isEntitySlug(to)) throw badRequest("invalid entity slug");
  if (from === to) throw badRequest("cannot merge an entity into itself");

  return sql.begin(async (tx) => {
    const rows = await tx<{ slug: string; name: string; aliases: string[]; merged_into: string | null }[]>`
      SELECT slug, name, aliases, merged_into FROM entity_profiles WHERE slug = ANY(${[from, to]}::text[]) FOR UPDATE`;
    const source = rows.find((row) => row.slug === from);
    const target = rows.find((row) => row.slug === to);
    if (!source || !target) return null;

    const chain = await mergeChain(tx);
    // 并进一个已经并走的主体，等于并进它最终落的那一个：链只有一层，读取时不必走两跳。
    // 链本身坏了（成环、超长）是数据问题：作为坏请求回给后台，不去猜一个终点。
    let into: string;
    try {
      into = finalSlug(to, chain);
    } catch (error) {
      if (error instanceof EntityChainError) throw badRequest(error.message);
      throw error;
    }
    if (into === from) throw badRequest("this merge would create a cycle");
    // 目标链的终点必须真是一行（链指向一个已删除的主体是坏数据）：不搬过去，免得外键在半路报错。
    const [destination] = await tx<{ name: string; aliases: string[] }[]>`
      SELECT name, aliases FROM entity_profiles WHERE slug = ${into}`;
    if (!destination) return null;

    const aliases = uniqueAliases([...destination.aliases, to, target.name, from, source.name, ...source.aliases]);
    if (source.merged_into !== into) {
      await tx`UPDATE entity_profiles SET merged_into = ${into}, updated_at = now() WHERE slug = ${from}`;
    }
    await tx`UPDATE entity_profiles SET aliases = ${aliases}, updated_at = now() WHERE slug = ${into}`;
    const moved = await tx`
      INSERT INTO article_entities (article_id, entity_slug, role, confidence, created_at)
      SELECT article_id, ${into}, role, confidence, created_at FROM article_entities WHERE entity_slug = ${from}
      ON CONFLICT (article_id, entity_slug) DO NOTHING
      RETURNING article_id`;
    await tx`DELETE FROM article_entities WHERE entity_slug = ${from}`;

    await audit(meta.actor, "entity.merge", `entity:${from}`, meta.reason ?? null,
      { slug: from, name: source.name, aliases: source.aliases, merged_into: source.merged_into },
      { into, aliases, moved: moved.length }, { db: tx, requestId: meta.requestId ?? undefined });

    return { from, into, moved: moved.length, aliases };
  });
}
