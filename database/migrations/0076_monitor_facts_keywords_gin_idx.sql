-- 词云与按关键词下钻：keywords 同样是数组。
CREATE INDEX CONCURRENTLY IF NOT EXISTS monitor_facts_keywords_gin_idx
  ON monitor_facts USING gin (keywords);
