import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import http from "node:http";
import sharp from "sharp";
import { config } from "@yuanjian/backend/config";
import { closeDb, sql } from "@yuanjian/backend/db";
import { upsertMaterial, type MediaItem } from "@yuanjian/backend/content/materials";
import { publishArticle } from "@yuanjian/backend/publication/publish";
import { loadMcpImages, mcpImageCandidates } from "@yuanjian/backend/publication/mcp-images";
import { imageIsPrepared, produceImage } from "@yuanjian/backend/media/images";
import { storeMedia } from "@yuanjian/backend/media/uploads";
import { stopBoss } from "@yuanjian/backend/jobs/queue";

after(async () => { await stopBoss(); await closeDb(); });

test("MCP pictures stay within public result IDs, article provenance and a three-image budget", async () => {
  const source = `mcp-pictures-${tag()}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, next_fetch_at)
    VALUES (${source}, 'Company news', 'rss', 'T1', 'editorial', false, '2100-01-01')`;
  const create = async (n: number, media: MediaItem[], html = "") => {
    const original = `https://publisher.example/${source}/${n}`;
    const title = `Article ${source} ${n}`;
    const { articleId: id } = await upsertMaterial({ sourceId: source, url: original, title, media, bodyHtml: html || null, via: "fetch", publishedAt: new Date() });
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected)
      VALUES (${id}, 1, 'rule', 'pass', 'ai-models', ${title}, ${`Summary ${n}`}, 90, true)`;
    await publishArticle(id, { releasedAt: new Date(Date.now() - 60000) });
    return { id, title, original };
  };
  const picture = (name: string): MediaItem => ({ kind: "image", url: `https://publisher.example/pictures/${name}.png`, width: 1200, height: 800 });
  const first = await create(1, [picture("one")]);
  const duplicate = await create(2, [picture("one")]);
  const bodyOnly = await create(3, [], "<p>Data</p><img src='/body-price.png' alt='价格走势图'>");
  const noPicture = await create(4, [picture("logo")]);
  const third = await create(5, [picture("three")]);
  const fourth = await create(6, [picture("four")]);
  const withdrawn = await create(7, [picture("withdrawn")]);
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = ${withdrawn.id}`;
  const future = await create(8, [picture("future")]);
  await sql`UPDATE publications SET visible_after = now() + interval '1 day' WHERE article_id = ${future.id}`;
  const images = await mcpImageCandidates([withdrawn, future, first, duplicate, bodyOnly, noPicture, third, fourth]);
  assert.deepEqual([...images.keys()], [first.id, bodyOnly.id, third.id, fourth.id]);
  assert.equal(images.get(bodyOnly.id)!.originalUrl, "https://publisher.example/body-price.png");
  assert.equal(images.get(first.id)!.sourceUrl, first.original);
  assert.equal((await mcpImageCandidates([{ ...first, original: third.original }])).size, 0, "an image cannot be attached to another article's link");
  assert.equal((await mcpImageCandidates([withdrawn, future, noPicture])).size, 0);
  assert.equal((await loadMcpImages([first], false)).size, 0);
  assert.equal((await loadMcpImages([first])).size, 0, "an unprepared upstream must not become a broken image in the reply");
  let color = 0;
  for (const entry of [first, bodyOnly, third, fourth]) {
    const bytes = await sharp({ create: { width: 720, height: 480, channels: 3, background: { r: ++color * 40, g: 30, b: 60 } } }).png().toBuffer();
    const stored = await storeMedia(bytes);
    await sql`UPDATE articles SET media = ${sql.json([{ kind: 'image', ...stored }])} WHERE id = ${entry.id}`;
  }
  const ready = await loadMcpImages([first, bodyOnly, third, fourth]);
  assert.deepEqual([...ready.keys()], [first.id, bodyOnly.id, third.id]);
  assert.equal((await loadMcpImages([fourth])).size, 1, "each reply gets its own bounded selection");
});

test("only a successfully fetched and decoded rendition becomes ready", async () => {
  const bytes = await sharp({ create: { width: 1200, height: 1800, channels: 3, background: '#123456' } }).png().toBuffer();
  const pixel = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#123456' } }).png().toBuffer();
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === '/missing' ? 502 : 200, { 'content-type': 'image/png' });
    res.end(req.url === '/chart' ? bytes : req.url === '/pixel' ? pixel : 'unavailable');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const old = config.allowPrivateNetworkFetch;
  config.allowPrivateNetworkFetch = true;
  try {
    assert.equal(await imageIsPrepared(`${base}/chart`, 'thumb'), false);
    const result = await produceImage(`${base}/chart`, 'thumb');
    assert.equal(await imageIsPrepared(`${base}/chart`, 'thumb'), true);
    const metadata = await sharp(result.body).metadata();
    assert.equal(metadata.width! / metadata.height!, 1200 / 1800, 'the chart is scaled, never cropped');
    await assert.rejects(produceImage(`${base}/missing`, 'thumb'));
    assert.equal(await imageIsPrepared(`${base}/missing`, 'thumb'), false);
    await produceImage(`${base}/pixel`, 'thumb');
    assert.equal(await imageIsPrepared(`${base}/pixel`, 'thumb'), false, 'a decoded tracking pixel is not a usable article preview');
  } finally {
    config.allowPrivateNetworkFetch = old;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
