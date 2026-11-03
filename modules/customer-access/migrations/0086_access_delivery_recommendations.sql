CREATE TABLE IF NOT EXISTS access_delivery_recommendations (
  profile_id text PRIMARY KEY REFERENCES mcp_profiles(id) ON DELETE CASCADE,
  offered_at timestamptz NOT NULL
);
