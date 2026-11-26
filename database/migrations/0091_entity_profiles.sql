CREATE TABLE IF NOT EXISTS entity_profiles (
  slug text PRIMARY KEY,
  name text NOT NULL,
  entity_type text NOT NULL CHECK (entity_type IN ('company', 'agency', 'threat_actor', 'product_material', 'industry_sector', 'regulation_cve')),
  aliases text[] NOT NULL DEFAULT '{}',
  description text,
  source text NOT NULL DEFAULT 'extracted' CHECK (source IN ('taxonomy', 'extracted', 'manual')),
  merged_into text REFERENCES entity_profiles(slug),
  updated_at timestamptz NOT NULL DEFAULT now()
)
;
