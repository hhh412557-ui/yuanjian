CREATE TABLE IF NOT EXISTS access_unbound_usage (
  id bigserial PRIMARY KEY,
  profile_id text,
  credential_kind text NOT NULL CHECK (credential_kind IN ('legacy-unbound', 'static-config')),
  tool text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('success', 'empty', 'error')),
  request_id text,
  duration_ms integer,
  result_count integer,
  error_code text,
  release_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
