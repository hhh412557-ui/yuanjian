CREATE TABLE access_usage (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL REFERENCES access_users(id),
  profile_id text NOT NULL,
  tool text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('success', 'empty', 'error')),
  created_at timestamptz NOT NULL DEFAULT now()
);
