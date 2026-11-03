CREATE TABLE access_users (
  id text PRIMARY KEY,
  code text NOT NULL UNIQUE,
  customer_id text NOT NULL REFERENCES access_customers(id),
  profile_id text UNIQUE REFERENCES mcp_profiles(id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true,
  verified_by text NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
