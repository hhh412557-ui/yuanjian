-- 可重取凭证的密文列：明文只在此列以 AES-256-GCM 信封加密保存，token_hash 仍是唯一校验依据。
-- 没有配置 PARTNER_TOKEN_KEY 时 Partner 通道整体拒绝服务，不会退化成明文落库。
ALTER TABLE mcp_profiles ADD COLUMN IF NOT EXISTS token_sealed text;
