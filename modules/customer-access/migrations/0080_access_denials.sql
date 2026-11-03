CREATE TABLE IF NOT EXISTS access_denials (
  id bigserial PRIMARY KEY,
  profile_id text,
  user_id text,
  customer_id text,
  tool text,
  reason text NOT NULL,
  status_code integer,
  request_id text,
  release_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
