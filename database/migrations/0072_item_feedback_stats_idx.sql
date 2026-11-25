-- 后台的聚合面板按主题 + 票型 + 时间取数（总反馈数、有用率、最近负反馈），一趟索引扫描覆盖。
CREATE INDEX CONCURRENTLY IF NOT EXISTS item_feedback_stats_idx
  ON item_feedback (topic_slug, vote, created_at DESC);
