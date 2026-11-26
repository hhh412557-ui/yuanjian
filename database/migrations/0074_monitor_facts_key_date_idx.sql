-- 看板的主查询：先按监控域与时间窗取数，再按维度切分（dimensions 计数与趋势序列共用这一趟）。
CREATE INDEX CONCURRENTLY IF NOT EXISTS monitor_facts_key_date_idx
  ON monitor_facts (monitor_key, occurred_on DESC, dimension_type);
