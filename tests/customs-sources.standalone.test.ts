import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { INDUSTRY_PROFILES } from "../packages/backend/src/publication/industry-relevance.ts";
import { INDUSTRY_KINDS } from "../packages/backend/src/publication/industry-value.ts";
import { fromHtml } from "../packages/backend/src/sources/web-list.ts";

const configured = JSON.parse(readFileSync(new URL("../industry/sources.json", import.meta.url), "utf8"));
const sources = new Map(configured.sources.map((source: any) => [source.id, source]));

test("the validated customs wave keeps only working sources enabled", () => {
  const ids = [
    "rss-us-cbp-newsroom",
    "rss-sg-customs-news",
    "rss-id-kemenkeu-jdih",
    "web-rs-customs-vesti",
    "web-sg-iras-newsroom",
    "web-eec-news",
    "web-eu-tax-customs-news",
    "web-jp-customs-news",
  ];
  for (const id of ids) assert.equal((sources.get(id) as any)?.enabled, true, id);
  // 泰国新闻按要求开启，但只走 TH_CUSTOMS_NEWS 窄规则；外事礼节性内容由相关性档挡掉，不靠关源。
  assert.equal((sources.get("web-th-customs-news") as any)?.enabled, true);
  assert.equal((sources.get("web-th-customs-announce") as any)?.enabled, true);
  assert.equal((sources.get("rss-us-cbp-newsroom") as any).config.feedUrl, "https://www.cbp.gov/rss/newsroom");
});

test("Japan Customs listing keeps its own date and excludes non-whitelisted sections", () => {
  const source = sources.get("web-jp-customs-news") as any;
  const html = `<div class="cp_container">
    <dl class="news-flex"><dt>2026年11月16日</dt><dd class="info-tag">その他</dd><dd><a href="/hozei/kaririku.html">航空仮陸揚貨物に係るNACCS申請の拡大について</a></dd></dl>
    <dl class="news-flex"><dt>2026年11月12日</dt><dd class="info-tag">採用</dd><dd><a href="/saiyou/jobs.html">採用情報を更新しました</a></dd></dl>
  </div>`;
  const candidates = fromHtml(html, "https://www.customs.go.jp/", source);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]!.publishedAt?.toISOString(), "2026-11-15T15:00:00.000Z");
  assert.match(candidates[0]!.url, /\/hozei\/kaririku\.html$/);
});

test("customs relevance admits trade decisions and rejects recruitment noise", () => {
  const profile = INDUSTRY_PROFILES["customs-compliance"]!;
  assert.deepEqual(profile.whole, [
    "rss-sg-customs-news", "web-rs-customs-vesti", "web-cn-gss-tariff",
    "web-wco-newsroom", "web-th-customs-announce", "json-fr-cbp-documents",
  ]);
  const thRule = profile.titled.find((rule) => rule.sources.includes("web-th-customs-news"))!;
  const thInclude = new RegExp(thRule.pattern, "i");
  assert.equal(thInclude.test("Thailand Customs Department hosts farewell dinner for outgoing ambassador"), false);
  assert.equal(thInclude.test("Thailand Customs issues notification on tariff classification"), true);
  const rule = profile.titled[0]!;
  const include = new RegExp(rule.pattern, "i");
  const exclude = new RegExp(profile.exclude, "i");
  assert.equal(include.test("New guidance on electricity imports under Centralised Clearance for Import"), true);
  assert.equal(include.test("航空仮陸揚貨物に係るNACCS申請の拡大について"), true);
  assert.equal(include.test("CBP modifies Withhold Release Order on imported goods"), true);
  assert.equal(exclude.test("CBP Northern Border Officer Recruitment Webinar"), true);
  assert.equal(include.test("Global Entry Mobile Enrollment event"), false);
  assert.ok(INDUSTRY_KINDS["customs-compliance"]?.some((kind) => kind.sources.includes("rss-us-cbp-newsroom")));
});

test("customs exclusion drops governance meetings without eating tariff policy", () => {
  const profile = INDUSTRY_PROFILES["customs-compliance"]!;
  const exclude = new RegExp(profile.exclude, "i");
  const include = new RegExp(profile.titled[0]!.pattern, "i");

  // 11/23 遗留噪音：EUCA 里尔首次管理委员会会议——机构组班子的通告，不含任何税则口径。
  const euMeeting = "欧盟海关总署在里尔召开首次管理委员会会议";
  const euMeetingEn = "EU Customs Authority holds first management board meeting in Lille";
  assert.equal(include.test(euMeeting), true, "相关性本身放行，正是要靠排除词拦下");
  assert.equal(include.test(euMeetingEn), true);
  assert.equal(exclude.test(euMeeting), true);
  assert.equal(exclude.test(euMeetingEn), true);

  // 同族机构会议：第 N 次管理委员会会议、选举主席，一并拦掉。
  assert.equal(exclude.test("EUCA 管理委员会第二次会议通过议事规则"), true);
  assert.equal(exclude.test("Customs management board elects new chair"), true);

  // 不能误杀「委员会 + 会议」的正式政策：关税税则委员会、WTO 保障措施委员会、
  // 美国国际贸易委员会裁决都是客户真正要看的东西，排除词只认「管理委员会」这个机构名。
  for (const title of [
    "国务院关税税则委员会公布2027年关税调整方案",
    "国务院关税税则委员会召开会议审议对美加征关税排除清单",
    "欧盟于2026年11月23日向WTO保障措施委员会通报，对部分复合输入材料启动保障措施调查",
    "美国国际贸易委员会对中国产塑料气球启动反倾销与反补贴调查",
    "美国国际贸易委员会就中国和墨西哥镁碳砖反倾销与反补贴税令启动快速五年复审",
    "Thailand Customs issues notification on tariff classification",
    "CBP modifies Withhold Release Order on imported goods",
    "Japan Customs holds seminar on EU customs reform for Japanese companies",
  ]) {
    assert.equal(exclude.test(title), false, title);
  }
});
