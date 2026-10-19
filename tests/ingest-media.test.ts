import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import sharp from "sharp";
process.env.INGEST_TOKEN = "acceptance-ingest-credential-only";
process.env.MODEL_CALLS_ENABLED = "false";
process.env.COLLECT_ENABLED = "false";
const { buildApp } = await import("../apps/api/src/app.ts");
const { sql, closeDb } = await import("@yuanjian/backend/db");
const { stopBoss } = await import("@yuanjian/backend/jobs/queue");
const { storeMedia, MAX_UPLOAD_BYTES } = await import("@yuanjian/backend/media/uploads");
const { xView, toFeedItemSummary } = await import("@yuanjian/backend/publication/items");
const { isApiOwned } = await import("@yuanjian/contracts/http-policy");
const app = await buildApp();
after(async () => { await app.close(); await stopBoss(); await closeDb(); });
const headers = { authorization: `Bearer ${process.env.INGEST_TOKEN}` };
const png = await sharp({ create: { width: 1440, height: 800, channels: 3, background: "#176b75" } }).png().toBuffer();
const data = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;

test("media upload authenticates, accepts its documented size, serves WebP and rejects invalid bytes", async () => {
  assert.equal((await app.inject({ method: "POST", url: "/api/ingest/media", payload: { data: data(png) } })).statusCode, 401);
  // Padding stays below the byte limit but pushes the base64 JSON above the old 10 MB request cap.
  const padded = Buffer.concat([png, Buffer.alloc(8 * 1024 * 1024)]);
  const response = await app.inject({ method: "POST", url: "/api/ingest/media", headers, payload: { data: data(padded) } });
  assert.equal(response.statusCode, 200);
  const stored = response.json();
  assert.equal(stored.width, 720);
  assert.equal(stored.height, 400);
  assert.match(stored.url, /^\/uploads\/media\/[0-9a-f]{16}\.webp$/);
  assert.ok(isApiOwned(stored.url));
  const served = await app.inject({ method: "GET", url: stored.url });
  assert.equal(served.statusCode, 200);
  assert.match(String(served.headers["content-type"]), /image\/webp/);
  assert.match(String(served.headers["cache-control"]), /immutable/);
  assert.equal((await sharp(served.rawPayload).metadata()).width, 720);
  const again = await storeMedia(png);
  assert.equal(again.url, stored.url);
  assert.equal((await app.inject({ method: "POST", url: "/api/ingest/media", headers, payload: { data: "data:image/png;base64,bm90LWFuLWltYWdl" } })).statusCode, 422);
  assert.equal((await app.inject({ method: "POST", url: "/api/ingest/media", headers, payload: { data: "https://example.com/image.png" } })).statusCode, 400);
  await assert.rejects(storeMedia(Buffer.alloc(MAX_UPLOAD_BYTES + 1)), /exceeds/);
  assert.equal((await app.inject({ method: "POST", url: "/api/ingest/media", headers, payload: { data: data(Buffer.alloc(MAX_UPLOAD_BYTES + 2048)) } })).statusCode, 413);
  assert.equal((await app.inject({ method: "GET", url: "/uploads/media/not-a-hash.webp" })).statusCode, 404);
});

test("rotated camera pictures report their encoded dimensions", async () => {
  const jpeg = await sharp({ create: { width: 1200, height: 600, channels: 3, background: "#176b75" } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const stored = await storeMedia(jpeg);
  const served = await app.inject({ method: "GET", url: stored.url });
  const meta = await sharp(served.rawPayload).metadata();
  assert.deepEqual([stored.width, stored.height], [meta.width, meta.height]);
});

test("duplicate imports attach new pictures without duplicate articles; unapproved sources cannot publish pictures", async () => {
  const stored = await storeMedia(png);
  const media = [{ kind: "image", url: stored.url, width: stored.width, height: stored.height, alt: "acceptance picture" }];
  for (const sourceId of ["ext-threat-intel", "unapproved-media-source"]) {
    await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,enabled) VALUES (${sourceId},${sourceId},'external','T2','editorial',true)`;
    const item = { title: `Media report ${sourceId}`, body: "Public test report", url: `https://example.org/${sourceId}` };
    const push = (items: unknown[]) => app.inject({ method: "POST", url: "/api/ingest/items", headers, payload: { sourceId, items } });
    assert.equal((await push([item])).statusCode, 200);
    assert.equal((await push([{ ...item, media }])).statusCode, 200);
    const rows = await sql`SELECT id,media,revision FROM articles WHERE source_id = ${sourceId}`;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.revision, 1);
    assert.equal(rows[0]!.media?.length ?? 0, sourceId === "ext-threat-intel" ? 1 : 0);
  }
  for (const source_id of ["ext-threat-intel", "unapproved-media-source"]) {
    const row = { source_id, zh_text: null, x_post: { text: "Test", media } };
    assert.equal(xView(row)!.media.length, source_id === "ext-threat-intel" ? 1 : 0);
    const forbidden = xView({ ...row, source_id: undefined });
    assert.equal(forbidden!.media.length, 0);
  }
});
