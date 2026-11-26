CREATE INDEX CONCURRENTLY IF NOT EXISTS article_entities_slug_idx ON article_entities (entity_slug, created_at DESC)
;
