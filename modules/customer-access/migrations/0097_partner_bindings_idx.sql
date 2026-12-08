-- 后台按「某合作方某账号下有哪些用户」翻页查询用。
CREATE INDEX CONCURRENTLY IF NOT EXISTS partner_bindings_partner_customer_idx ON partner_bindings (partner_code, external_customer_ref);
