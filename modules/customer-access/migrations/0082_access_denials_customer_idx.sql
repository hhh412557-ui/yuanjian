CREATE INDEX CONCURRENTLY IF NOT EXISTS access_denials_customer_time_idx ON access_denials (customer_id, created_at DESC) WHERE customer_id IS NOT NULL;
