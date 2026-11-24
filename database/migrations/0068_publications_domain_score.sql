-- 定制主题按业务分排序与取数，域名分是排序键，投影在 publications 上。
ALTER TABLE publications ADD COLUMN IF NOT EXISTS domain_score numeric(5, 2);
