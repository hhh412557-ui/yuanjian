CREATE INDEX CONCURRENTLY IF NOT EXISTS access_denials_time_idx ON access_denials (created_at DESC);
