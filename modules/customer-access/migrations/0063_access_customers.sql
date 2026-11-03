CREATE TABLE access_customers (
  id text PRIMARY KEY,
  code text NOT NULL UNIQUE,
  owner_ref text NOT NULL,
  ledger_ref text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
