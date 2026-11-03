CREATE TABLE access_activation_codes (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES access_users(id),
  code_hash text NOT NULL UNIQUE,
  code_prefix text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
