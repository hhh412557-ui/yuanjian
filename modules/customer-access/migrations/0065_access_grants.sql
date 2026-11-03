CREATE TABLE access_grants (
  customer_id text PRIMARY KEY REFERENCES access_customers(id),
  plan_code text NOT NULL DEFAULT 'free' CHECK (plan_code = 'free'),
  active boolean NOT NULL DEFAULT true,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  allowed_tools text[] NOT NULL,
  max_window text NOT NULL CHECK (max_window IN ('7d', '30d', 'all')),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
