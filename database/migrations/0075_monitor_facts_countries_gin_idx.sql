-- 世界地图与按国家下钻：country_codes 是数组，只有 GIN 能走索引。
CREATE INDEX CONCURRENTLY IF NOT EXISTS monitor_facts_countries_gin_idx
  ON monitor_facts USING gin (country_codes);
