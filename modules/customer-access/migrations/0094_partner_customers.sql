-- 合作方客户映射：元明侧一个账号（external_customer_ref）对应元见一个客户档案。
-- 直发模式下客户档案由 Partner 接口自动创建，这张表保证同一账号重复开卡不会重复建档。
CREATE TABLE partner_customers (
  partner_code text NOT NULL,
  external_customer_ref text NOT NULL,
  customer_id text NOT NULL UNIQUE REFERENCES access_customers(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (partner_code, external_customer_ref)
);
