-- 业务分：按档权重表由五轴复算得到的 0–100 分，通用档留空（沿用 score）。
ALTER TABLE analyses ADD COLUMN IF NOT EXISTS domain_score numeric(5, 2);
