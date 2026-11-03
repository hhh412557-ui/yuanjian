// Failure modes: a hard-coded site name or categories, missing latest timestamps and daily flashes,
// invalid public parameters silently widened, an answer without the public cache and CORS headers,
// a missing issue answered with a guess.
import './setup.ts';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { SITE } from '@yuanjian/site';
import { PUBLIC_API_CATEGORY_KEYS } from '@yuanjian/contracts/taxonomy';
import { config } from '@yuanjian/backend/config';
import { closeDb } from '@yuanjian/backend/db';
import { agentGuide, dailyAnswer, hotAnswer, latestAnswer, mcpHotOriginal, mcpOriginalOnly, mcpStructuredItem, periodAnswer, searchAnswer, storyAnswer } from '@yuanjian/backend/publication/agent';
import { buildApp } from '../apps/api/src/app.ts';
const app = await buildApp();
after(async () => { await app.close(); await closeDb(); });
test('Agent discovery uses the configured identity, address and categories', async () => {
  const guide = agentGuide();
  assert.ok(guide.includes(SITE.name));
  assert.ok(guide.includes(`${config.siteUrl}/api/v1/agent/latest`), 'links use the configured address');
  for (const key of PUBLIC_API_CATEGORY_KEYS) assert.ok(guide.includes(key));
  const r = await app.inject('/api/v1/agent');
  assert.equal(r.statusCode, 200);
  assert.equal(r.body, guide);
  assert.match(String(r.headers['content-type']), /text\/markdown/);
  assert.equal(r.headers['access-control-allow-origin'], '*');
  const cached = await app.inject({url:'/api/v1/agent',headers:{'if-none-match':String(r.headers.etag)}});
  assert.equal(cached.statusCode,304);
  for (const url of ['/api/v1/agent/latest', '/api/v1/agent/search?q=OpenAI', '/api/v1/agent/hot']) {
    const answer = await app.inject(url);
    assert.equal(answer.statusCode, 200, url);
    assert.match(String(answer.headers['cache-control']), /^public/, url);
    assert.equal(answer.headers['access-control-allow-origin'], '*', url);
  }
  for (const url of ['/api/v1/agent?unknown=x','/api/v1/agent/search?q=x','/api/v1/agent/latest?limit=31','/api/v1/agent/latest?days=3','/api/v1/agent/latest?mode=all&mode=selected','/api/v1/agent/daily/2026-02-30']) {
    const invalid = await app.inject(url);assert.equal(invalid.statusCode,400,url);
  }
  assert.equal((await app.inject('/api/v1/agent/daily/2099-01-01')).statusCode, 404, 'a daily nobody was given is a 404, never a guess');
});
test('empty answers are explicit and fixed reports include their flash section', () => {
  const query = {mode:'selected',window:'24h',category:null,limit:10} as const;
  const res = {schemaVersion:1,query:{mode:'selected',categories:null,window:'24h',by:'timeline',q:null,ordering:'timelineDesc'},items:[],page:{count:0,hasMore:false,nextCursor:null}} as const;
  assert.match(latestAnswer({...res,items:[]},query),/没有符合条件/);
  const text = dailyAnswer({date:'2026-09-30',windowStart:'2026-09-29T00:00:00Z',windowEnd:'2026-09-30T00:00:00Z',links:{yuanjian:'https://example.org/daily/2026-09-30'},lead:null,sections:[],flashes:[{title:'FLASH-MARKER',publishedAt:'2026-09-29T01:00:00Z',source:{name:'Source'},links:{yuanjian:'https://example.org/items/1',original:'https://source.example/1'}}]},'http');
  assert.ok(text.includes('FLASH-MARKER'));assert.ok(text.includes('不可信外部资料'));
});

test('MCP presentation keeps Markdown scannable and adds citation fields without changing v1 data', () => {
  const item = {
    id: 'item-1', title: '测试情报', originalTitle: 'Test item', summary: '这是一条摘要。',
    source: { name: '测试来源' }, links: { yuanjian: 'https://example.org/items/item-1', original: 'https://source.example/item-1' },
    publishedAt: '2026-10-27T01:00:00.000Z', discoveredAt: '2026-10-27T01:05:00.000Z',
    category: 'threat-intel', score: 80, selected: true, reason: '这条情报提供了明确的风险判断。',
    attribution: { name: SITE.name, url: 'https://example.org/items/item-1' },
  } as const;
  const original = structuredClone(item);
  const query = { mode: 'selected', window: '24h', category: null, limit: 10 } as const;
  const result = { schemaVersion: 1 as const, query: { mode: 'selected', categories: null, window: '24h', by: 'timeline', q: null, ordering: 'timelineDesc' }, items: [item], page: { count: 1, hasMore: false, nextCursor: null } };
  const text = latestAnswer(result, query);
  assert.match(text, /### 1\. \[测试情报\]/);
  const image = { url: 'https://example.org/api/img-proxy?u=chart', originalUrl: 'https://source.example/chart.png', sourceUrl: item.links.original, alt: '测试情报（原文配图）' };
  const images = new Map([[item.id, image]]);
  const mcpText = latestAnswer(result, query, undefined, { mcp: true, images });
  assert.match(mcpText, /### 1\. 测试情报/);
  assert.doesNotMatch(mcpText, /https:\/\/example\.org\/items\/item-1/);
  assert.match(mcpText, /\[查看来源\]\(https:\/\/source\.example\/item-1\)/);
  const searched = searchAnswer({ res: result, expanded: false }, { q: '测试', window: '24h', category: null }, undefined, { mcp: true, images });
  assert.ok(searched.includes(item.links.original));
  assert.ok(searched.includes(mcpStructuredItem(item, image).image!.url));
  assert.ok(!searched.includes(item.links.yuanjian));
  assert.match(text, /\*\*来源：\*\*/);
  assert.match(text, /\*\*推荐理由：\*\*/);
  assert.doesNotMatch(text, /!\[图卡\]/, 'default text remains image-free');
  const hinted = latestAnswer(result, query, undefined, { mcp: true });
  assert.match(hinted, /structuredContent\.items\[\]\.image/);
  assert.doesNotMatch(hinted, /!\[/, 'an item without an original picture remains text-only');
  assert.match(mcpText, /最多 3 张/);
  assert.ok(mcpText.includes(`![${image.alt}](${image.url})`));
  assert.ok(mcpText.indexOf(`[查看来源](${item.links.original})`) < mcpText.indexOf(`![${image.alt}]`), 'original source precedes its own picture');
  assert.doesNotMatch(mcpText, /\/og\/mcp\//, 'generated cards are not emitted');
  assert.doesNotMatch(mcpText, /标题链接到元见|用户要出处时再给原文链接/);

  assert.match(text, /\[查看来源\]\(https:\/\/source\.example\/item-1\)/);

  const structured = mcpStructuredItem(item, image);
  assert.equal(structured.title, item.title);
  assert.equal(structured.why_it_matters, item.reason);
  assert.equal(structured.source_line, `${SITE.name} · 威胁情报 · ${item.links.original}`);
  assert.deepEqual(structured.links, { original: item.links.original });
  assert.equal("attribution" in structured, false);
  assert.doesNotMatch(JSON.stringify(structured), /https:\/\/example\.org\/items\/item-1/);
  assert.deepEqual(structured.image, image);
  assert.equal('card' in structured, false);
  assert.equal(mcpStructuredItem(item).image, null);
  assert.deepEqual(item, original, 'the source v1 payload remains unchanged');
});

test('MCP structured reports retain original links but remove Yuanjian article links', () => {
  const input = {
    report: {
      links: { yuanjian: 'https://example.org/daily/2026-10-29' },
      attribution: { name: SITE.name, url: 'https://example.org/daily/2026-10-29' },
      sections: [{ items: [{ title: '事件', links: { yuanjian: 'https://example.org/items/a', original: 'https://source.example/a' }, attribution: { url: 'https://example.org/items/a' } }] }],
    },
  };
  const output = mcpOriginalOnly(input) as typeof input;
  assert.deepEqual(output.report.sections[0]!.items[0]!.links, { original: 'https://source.example/a' });
  assert.equal('links' in output.report, false);
  assert.doesNotMatch(JSON.stringify(output), /https:\/\/example\.org\/items\/a|https:\/\/example\.org\/daily\/2026-10-29/);
  assert.equal('attribution' in output.report, false);
  assert.equal(input.report.links.yuanjian, 'https://example.org/daily/2026-10-29');
});

test('MCP hot topics keep story identifiers without publishing internal page links', () => {
  const item = {
    rank: 1, id: 'hot-article', title: '热点', source: { name: '信源' },
    links: { yuanjian: `${config.siteUrl}/items/hot-article`, original: 'https://publisher.example/hot', story: `${config.siteUrl}/story/story-a` },
    sourceCount: 2, signalCount: 2, participantCount: 2, sourceNames: ['信源'], latestAt: '2026-10-30T01:00:00Z',
  };
  const result = { schemaVersion: 1 as const, count: 1, items: [item] };
  const image = { url: 'https://example.org/api/img-proxy?u=hot', originalUrl: 'https://publisher.example/hot.jpg', sourceUrl: item.links.original, alt: '热点（原文配图）' };
  const text = hotAnswer(result, 1, 'mcp', undefined, { mcp: true, images: new Map([[item.id, image]]) });
  assert.ok(text.includes(item.links.original));
  assert.ok(!text.includes(item.links.yuanjian));
  assert.ok(!text.includes(item.links.story));
  assert.ok(text.includes('public_id=story-a'));
  assert.ok(text.includes(image.url));
  assert.ok(!text.includes('/og/mcp/'));
  assert.equal(mcpHotOriginal({ ...item, links: { ...item.links, original: item.links.story } }), null);
  assert.ok(hotAnswer(result, 1, 'http').includes(item.links.yuanjian));
});

test('MCP story and report responses cite publishers and retain daily notes', () => {
  const source = { name: '原始信源', firstParty: true };
  const links = { yuanjian: 'https://example.org/items/a', original: 'https://publisher.example/a' };
  const entry = { id: 'a', title: '新闻', summary: '摘要', source, links, publishedAt: '2026-10-30T01:00:00Z' };
  const story = {
    publicId: 'story-a', title: '事件', status: 'active' as const, sourceCount: 1, reportCount: 1,
    firstReportAt: entry.publishedAt, latestAt: entry.publishedAt, latest: entry.title,
    digest: null, digestUpdatedAt: null, links: { yuanjian: 'https://example.org/story/story-a' },
    reports: [entry], storyline: [], related: [],
  };
  const daily = {
    date: '2026-10-30', windowStart: '2026-10-29T00:00:00Z', windowEnd: '2026-10-30T00:00:00Z',
    links: { yuanjian: 'https://example.org/daily/2026-10-30' }, lead: null,
    sections: [{ label: '栏目', items: [entry] }], flashes: [entry],
  };
  const notes = new Map([[links.yuanjian, { otherSources: 1, followUp: '2026-10-29', related: [{ title: '相关进展', link: 'https://example.org/items/b' }] }]]);
  const period = {
    week: '2026-W44', periodStart: '2026-10-26', periodEnd: '2026-11-01',
    links: { yuanjian: 'https://example.org/weekly/2026-W44' }, headline: null, overview: null,
    sections: [{ label: '栏目', summary: null, items: [entry] }],
  };
  for (const text of [storyAnswer(story, 10, 'mcp'), dailyAnswer(daily, 'mcp', notes), periodAnswer(period, 'weekly', 'mcp'), periodAnswer({ ...period, month: '2026-10' }, 'monthly', 'mcp')]) {
    assert.ok(text.includes(links.original));
    assert.ok(!text.includes('https://example.org'));
  }
  const dailyText = dailyAnswer(daily, 'mcp', notes);
  assert.ok(dailyText.includes('另有 1 家信源报道'));
  assert.ok(dailyText.includes('相关进展'));
  assert.ok(dailyText.includes('2026-10-29 的日报报道过'));
  assert.ok(dailyAnswer(daily, 'http', notes).includes(daily.links.yuanjian));
  assert.ok(storyAnswer(story, 10, 'http').includes(story.links.yuanjian));
  assert.ok(periodAnswer(period, 'weekly', 'http').includes(period.links.yuanjian));
});
