-- Operators can revoke a profile without exposing or storing its bearer token.
ALTER TABLE mcp_profiles ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
