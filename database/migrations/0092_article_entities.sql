CREATE TABLE IF NOT EXISTS article_entities (
  article_id text NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  entity_slug text NOT NULL REFERENCES entity_profiles(slug) ON DELETE CASCADE,
  role text,
  confidence numeric(4, 3),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (article_id, entity_slug)
)
;
