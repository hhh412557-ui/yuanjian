import "./setup.ts";
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { config } from "@yuanjian/backend/config";
import { articleImages } from "@yuanjian/backend/content/article-images";
import { readable } from "@yuanjian/backend/content/extract";
import { sourceMayPublishMedia } from "@yuanjian/backend/media/policy";
import { loadMcpImages, sourcePicture } from "@yuanjian/backend/publication/mcp-images";
import { fetchRss } from "@yuanjian/backend/sources/rss";

const item = { id: "one", title: "PTA 价格走势", original: "https://publisher.example/news/one" };

test("source pictures exclude chrome and private links, preserve charts and cite their own article", () => {
  const excluded = [
    "https://publisher.example/logo.png", "https://publisher.example/avatar-1.jpg",
    "https://publisher.example/ads/banner.jpg", "https://publisher.example/qrcode.png",
    "http://127.0.0.1/photo.jpg", "http://169.254.169.254/photo.jpg", "https://localhost/image.jpg",
    "https://publisher.example/og/mcp/items/one.png", "javascript:alert(1)",
  ].map((url) => ({ kind: "image" as const, url }));
  excluded.push({ kind: "image", url: "https://publisher.example/placeholder.gif" });
  assert.equal(sourcePicture(excluded, item, new Set()), null);
  const pictures = [
    ...excluded, { kind: "image" as const, url: "https://publisher.example/tiny.png", width: 1, height: 1 },
    { kind: "image" as const, url: "https://publisher.example/photo.jpg", width: 800, height: 600 },
    { kind: "image" as const, url: "https://publisher.example/price(1).png", alt: "价格走势图", width: 1200, height: 1800 },
  ];
  const image = sourcePicture(pictures, item, new Set())!;
  assert.equal(image.originalUrl, "https://publisher.example/price(1).png");
  assert.equal(image.sourceUrl, item.original);
  assert.equal(new URL(image.url).searchParams.get("mode"), "thumb");
  assert.equal(new URL(image.url).searchParams.get("u"), image.originalUrl);
  assert.equal(image.height, 1800, "chart proportions are not cropped into a banner");
  assert.equal(sourcePicture([pictures.at(-1)!], item, new Set([image.originalUrl])), null);
  assert.equal(sourcePicture(pictures, { ...item, original: null }, new Set()), null);
  assert.equal(sourceMayPublishMedia("company-news", "mcp"), true);
  assert.equal(sourceMayPublishMedia("company-news"), false, "MCP previews do not broaden web publication");
});

test("HTML extraction handles single quotes, lazy pictures, alt text and relative URLs", () => {
  const pictures = articleImages("<img src='/chart.png?a=1&amp;b=2' alt='价格走势' width='900' height='700'><img data-src='/photo.jpg' src='/placeholder.gif'><img src='javascript:bad'><img src='/photo.jpg'>", item.original);
  assert.equal(pictures.length, 2);
  assert.equal(pictures[0]!.url, "https://publisher.example/chart.png?a=1&b=2");
  assert.equal(pictures[0]!.alt, "价格走势");
  assert.equal(pictures[1]!.url, "https://publisher.example/photo.jpg");
  const body = readable(`<html><body><article><p>${"The article reports its own price data. ".repeat(30)}</p><img src='/chart.png' alt='价格走势' width='900' height='700'></article></body></html>`, item.original);
  assert.equal(body?.images[0]?.url, "https://publisher.example/chart.png");
});

test("RSS teaser pictures, media namespaces and Atom enclosures are collected without a page request", async () => {
  const rss = `<rss xmlns:media="http://search.yahoo.com/mrss/"><channel><item><title>Price news</title><link>${item.original}</link><description><![CDATA[<p>Summary</p><img src='/summary.jpg'/>]]></description><enclosure type="image/png" url="/enclosure.png"/><media:content medium="image" type="image/png" url="/chart.png" width="1200" height="800"/><media:thumbnail url="/thumb.jpg"/><media:content type="video/mp4" url="/movie.mp4"/></item></channel></rss>`;
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Company news</title><link href="${item.original}"/><link rel="enclosure" type="image/jpeg" href="/atom.jpg"/><summary type="html">&lt;img src='/atom-summary.jpg'/&gt;</summary></entry></feed>`;
  const server = http.createServer((req, res) => { res.writeHead(200, { "content-type": "application/xml" }); res.end(req.url === "/atom" ? atom : rss); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const old = config.allowPrivateNetworkFetch;
  config.allowPrivateNetworkFetch = true;
  try {
    for (const [path, expected] of [["/rss", ["summary.jpg", "enclosure.png", "chart.png", "thumb.jpg"]], ["/atom", ["atom-summary.jpg", "atom.jpg"]]] as const) {
      const got = await fetchRss({ id: `picture-${path}`, config: { feedUrl: `${base}${path}` } } as never);
      const urls = got.candidates[0]!.media!.map((m) => m.url);
      assert.deepEqual(urls, expected.map((name) => `https://publisher.example/${name}`));
      assert.equal(got.candidates[0]!.bodyHtml, null, "picture collection must not turn a teaser into licensed full text");
    }
  } finally {
    config.allowPrivateNetworkFetch = old;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("text-only and empty queries never load images or query the database", async () => {
  assert.equal((await loadMcpImages([item], false)).size, 0);
  assert.equal((await loadMcpImages([])).size, 0);
});
