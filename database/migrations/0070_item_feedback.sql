-- 条目级「有用 / 没用」反馈（PRD §3）：一个访客对一条情报只留一行，切换与取消都改这一行
-- （site/item-feedback.ts）。与全站意见箱 feedback 表分开放：那张表是给人读的留言，这张是给评分
-- 校准用的计数信号，两者的读取、导出与保留期都不同。
CREATE TABLE item_feedback (
  id          bigserial PRIMARY KEY,
  article_id  text NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  -- 反馈发生时的上下文主题（从主题页投的票）；主信息流与详情页为空。
  topic_slug  text,
  vote        text NOT NULL CHECK (vote IN ('useful', 'not_useful')),
  -- 「没用」的原因胶囊；「有用」不记原因。白名单在 site/item-feedback.ts 里再校验一次。
  reason_code text CHECK (reason_code IN ('irrelevant', 'non_compliance', 'duplicate', 'bad_summary', 'outdated', 'other')),
  note        text,
  -- 浏览器本地匿名 ID + 服务端 salt 的 HMAC：可用于去重与限频，不能还原成访客身份。
  voter_hash  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
