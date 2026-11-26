-- 行业监控的结构化事实（PRD §4.3）：一条公开条目一行，由 worker 的 monitor.extract 抽取写入
-- （editorial/monitor-extract.ts）。
--
-- 这张表只存抽取结果，不存「这条该不该给客户看」：读取一律联合 publications 并套主题准入条件
-- （publication/monitors.ts），所以条目撤回、或不再属于这个监控主题时，看板自动少这一条，
-- 不需要同步删行。article_id 做主键：一篇文章只属于一个监控域，重抽就是覆盖这一行。
CREATE TABLE monitor_facts (
  article_id      text PRIMARY KEY REFERENCES articles (id) ON DELETE CASCADE,
  -- ransomware / customs（industry/monitors.ts 的 MonitorKey）。
  monitor_key     text NOT NULL,
  -- 业务维度白名单里的键；不在白名单里的模型输出整条作废，不落库。
  dimension_type  text NOT NULL,
  -- 事件发生或披露日；原文没有明确日期时为空，读取时退回条目的北京时间日。
  occurred_on     date,
  -- ISO-2 国家码（大写去重）与合规/技术主题词，都是原文明确出现的才留。
  country_codes   text[] NOT NULL DEFAULT '{}',
  keywords        text[] NOT NULL DEFAULT '{}',
  -- 量化指标（ransomAmountUsd / tariffRatePct）：原文没写明数值时为空对象，绝不推算。
  metrics         jsonb NOT NULL DEFAULT '{}',
  -- 归一化后的主体 { name, type, slug }，供 Phase 4 的主体进展页使用。
  entities        jsonb NOT NULL DEFAULT '[]',
  -- 支撑上面每个字段的原文短句：抽取时逐句回原文核对，对不上的丢掉。
  evidence_quotes jsonb NOT NULL DEFAULT '[]',
  model           text,
  prompt_version  text,
  receipt_id      bigint,
  extracted_at    timestamptz NOT NULL DEFAULT now()
);
