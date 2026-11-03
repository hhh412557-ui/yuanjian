CREATE INDEX CONCURRENTLY IF NOT EXISTS access_usage_time_idx ON access_usage (created_at DESC, id DESC);
