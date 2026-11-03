CREATE INDEX CONCURRENTLY IF NOT EXISTS access_usage_user_time_idx ON access_usage (user_id, created_at DESC);
