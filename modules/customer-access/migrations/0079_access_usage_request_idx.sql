CREATE INDEX CONCURRENTLY IF NOT EXISTS access_usage_request_idx ON access_usage (request_id, created_at DESC) WHERE request_id IS NOT NULL;
