-- 合作方用户绑定：一个外部用户标识对应一个元见使用者与一枚 MCP 凭证。
-- 唯一键保证「同一用户重复取 key 返回同一把」，也保证一枚凭证不会被两个外部用户共用。
CREATE TABLE partner_bindings (
  id text PRIMARY KEY,
  partner_code text NOT NULL,
  external_customer_ref text NOT NULL,
  external_user_ref text NOT NULL,
  customer_id text NOT NULL REFERENCES access_customers(id),
  user_id text NOT NULL UNIQUE REFERENCES access_users(id),
  profile_id text NOT NULL UNIQUE REFERENCES mcp_profiles(id),
  label text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_pull_at timestamptz,
  UNIQUE (partner_code, external_user_ref)
);
